import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { BUILDING_TYPES, PERIODS, deserialize, serialize, ROAD_TYPES, TIME_BALANCE, trafficFreight, trafficVolume, TRAFFIC_BALANCE, TRADE_FIGURES, buildingTrafficZone, createState, creditMilestones, generateTerrain, heightAt, step, submit, type Command, type SimState } from "../packages/sim/src/index";
import { FULL_DEMAND, holdDemand } from "../packages/sim/test/demand-helper";
import { chainRole, loadsShort, supplyOf } from "../packages/client/src/ui/trade-lines";
import { frames, openCity, settle } from "./helpers";

// M5.7-17 (#959): the trade panel and the supply lines of the readouts.
// Two quarters of 4 by 4 street blocks at the end of an avenue from the
// north outside connection's stub, as in freight-delay.spec.ts, grown for
// a month with every bar held full and saved paused, so the figures hold
// still while a step reads them. The first has homes, shops and offices and
// no industry, so its shops import every load of goods. The second has
// industry, and while it grows its plants and factories make three times
// what the chain gives a job, so it exports.

const SEED = 2026;
const DAY = TIME_BALANCE.ticksPerDay;
const SCREENSHOTS = join("test-results", "trade");
const STUB = { x: 5592, z: 200 };
const GATE = { x: 5592, z: 960 };
const SPACING = 96;
const NO_INDUSTRY = ["rcrr", "rorr", "rrcr", "orrc"];
const WITH_INDUSTRY = ["rcri", "rirr", "rrcr", "irri"];
const LETTER: Readonly<Record<string, string>> = { r: "residential", c: "commercial", o: "office", i: "industrial" };

type Vec3 = readonly [number, number, number];
declare const window: {
  cityCouncil: {
    camera: Promise<{ rig: { setPose(position: Vec3, target: Vec3): void }; project(x: number, y: number, z: number): { x: number; y: number } }>;
    view: Promise<{ buildingTop(id: number): { x: number; y: number; z: number } | null }>;
  };
};
declare const document: { body: { dataset: Record<string, string | undefined> } };

let seq = 0;
function apply(state: SimState, type: string, payload: unknown): void {
  const c: Command = { seq: ++seq, playerId: "fixture", type, payload };
  const result = submit(state, c);
  if (!result.ok) throw new Error(`${type}: ${result.reason}`);
  for (let i = 0; i < 2000 && state.log.at(-1)?.seq !== c.seq; i++) step(state);
  if (state.log.at(-1)?.seq !== c.seq) throw new Error(`${type} did not apply`);
}

function buildTown(quarter: readonly string[], chainTimes: number, days = 2): SimState {
  const state = createState(SEED);
  creditMilestones(state);
  state.budget.treasury = 1e9;
  apply(state, "BuildRoad", { from: STUB, to: GATE, type: "avenue" });
  const x = GATE.x - 2 * SPACING;
  const z = GATE.z;
  apply(state, "BuildRoadGrid", { origin: { x, z }, along: { x: x + 4 * SPACING, z }, across: { x, z: z + 4 * SPACING }, depth: SPACING - 12, width: SPACING - 12, type: "street" });
  quarter.forEach((line, row) =>
    [...line].forEach((letter, col) => {
      const bx = x + col * SPACING;
      const mid = z + row * SPACING + SPACING / 2;
      apply(state, "ZoneCells", { zone: LETTER[letter], density: 1, rects: [{ from: { x: bx + 3, z: mid }, to: { x: bx + SPACING - 3, z: mid }, width: SPACING - 6 }] });
    }),
  );
  const rates = TRAFFIC_BALANCE.chain.perJob.values;
  const made = { plantMakes: rates.plantMakes, factoryMakes: rates.factoryMakes };
  rates.plantMakes = chainTimes * made.plantMakes;
  rates.factoryMakes = chainTimes * made.factoryMakes;
  try {
    holdDemand(FULL_DEMAND, () => {
      for (let k = 0; k < 30 * DAY; k++) step(state);
    });
    for (let k = 0; k < days * DAY; k++) step(state);
  } finally {
    Object.assign(rates, made);
  }
  apply(state, "SetSpeed", { speed: 0 });
  return state;
}

/** The avenue's segments between the stub and the quarter, each with the direction that runs into town, toward the quarter (0 from end a to end b). */
function avenue(state: SimState): { seg: number; ends: readonly [number, number, number, number]; inbound: number }[] {
  const r = state.roads;
  const out: { seg: number; ends: readonly [number, number, number, number]; inbound: number }[] = [];
  for (let seg = 0; seg < r.segA.length; seg++) {
    if (((r.segFlags[seg] ?? 0) & 1) === 0) continue;
    const a = r.segA[seg] ?? 0;
    const b = r.segB[seg] ?? 0;
    const ends = [r.nodeX[a] ?? 0, r.nodeZ[a] ?? 0, r.nodeX[b] ?? 0, r.nodeZ[b] ?? 0] as const;
    const on = Math.abs(ends[0] - GATE.x) < 1 && Math.abs(ends[2] - GATE.x) < 1 && Math.min(ends[1], ends[3]) >= STUB.z - 1 && Math.max(ends[1], ends[3]) <= GATE.z + 1 && Math.abs(ends[3] - ends[1]) > 50;
    if (on) out.push({ seg, ends, inbound: ends[1] < ends[3] ? 0 : 1 });
  }
  return out;
}

/** Takes up a piece of the avenue between the stub and the quarter, so no road reaches an outside connection, and runs two game days so a balance lands without one. */
function cutOff(state: SimState): void {
  const piece = avenue(state)[0];
  if (!piece) throw new Error("no piece of the avenue to take up");
  apply(state, "SetSpeed", { speed: 1 });
  apply(state, "BulldozeRoad", { segments: [piece.seg], ends: [piece.ends], types: [ROAD_TYPES[state.roads.segType[piece.seg] ?? 0]?.id ?? ""] });
  for (let k = 0; k < 2 * DAY; k++) step(state);
  apply(state, "SetSpeed", { speed: 0 });
}

/** The supply line the readout of building `id` gives, worked out in Node from the city's own figures. */
function supplyIn(city: SimState, id: number): string | null {
  const zone = buildingTrafficZone(city, id);
  return supplyOf(city.buildings.type[id] ?? 0, zone < 0 ? undefined : city.traffic.trade.subarray(zone * TRADE_FIGURES, (zone + 1) * TRADE_FIGURES));
}

/** The first live building of the kind `test` picks whose readout has a supply line, by id. */
function pick(city: SimState, test: (type: number) => boolean): { id: number; line: string } {
  const b = city.buildings;
  for (let id = 0; id < b.type.length; id++) {
    // Live (1) and not abandoned (4): an abandoned building's readout has no supply line.
    if (((b.flags[id] ?? 0) & 5) !== 1 || !test(b.type[id] ?? 0)) continue;
    const line = supplyIn(city, id);
    if (line) return { id, line };
  }
  throw new Error("no such building with a supply line");
}

/** The town with industry, grown once and kept as bytes, so the two tests that open it, one after taking up the avenue, each get a copy. */
let industryBytes: Uint8Array | null = null;
function industryTown(): SimState {
  // A month longer than the other town, so the trade panel has the two months of history its trend line needs past the empty first month.
  industryBytes ??= serialize(buildTown(WITH_INDUSTRY, 3, 32));
  return deserialize(industryBytes).state;
}

const isFactory = (type: number) => BUILDING_TYPES[type]?.makes === "goods";
const isPlant = (type: number) => BUILDING_TYPES[type]?.makes === "materials";
const isShop = (type: number) => BUILDING_TYPES[type]?.zone === "commercial" && chainRole(type) !== null;

async function shot(page: Page, info: TestInfo, name: string): Promise<void> {
  await settle(page, { timeout: 60_000 });
  mkdirSync(SCREENSHOTS, { recursive: true });
  const body = await page.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
  await info.attach(name, { body, contentType: "image/png" });
}

/** Looks down on the quarter from the south and waits for its buildings. */
async function look(page: Page): Promise<void> {
  const cx = GATE.x;
  const cz = GATE.z + 2 * SPACING;
  const g = heightAt(generateTerrain(SEED), cx, cz);
  await page.evaluate(async ([p, t]) => (await window.cityCouncil.camera).rig.setPose(p, t), [
    [cx, g + 420, cz + 320],
    [cx, g, cz],
  ] as const);
  await page.waitForFunction(() => document.body.dataset["buildingsPending"] === "0" && document.body.dataset["buildingsSettled"] === "true", null, { timeout: 60_000 });
  await frames(page, 4);
}

/** Looks straight down on the quarter from above the height where cars are drawn (CARS.highest), so a click lands on a building and never on a car or truck. */
async function lookAboveCars(page: Page): Promise<void> {
  const cx = GATE.x;
  const cz = GATE.z + 2 * SPACING;
  const g = heightAt(generateTerrain(SEED), cx, cz);
  await page.evaluate(async ([p, t]) => (await window.cityCouncil.camera).rig.setPose(p, t), [
    [cx, g + 1000, cz + 200],
    [cx, g, cz],
  ] as const);
  await page.waitForFunction(() => document.body.dataset["buildingsPending"] === "0" && document.body.dataset["buildingsSettled"] === "true", null, { timeout: 60_000 });
  await frames(page, 4);
}

/** Points at building `id` with no tool on and waits for its readout. */
async function hover(page: Page, id: number): Promise<void> {
  const top = await page.evaluate(async (b) => (await window.cityCouncil.view).buildingTop(b), id);
  if (!top) throw new Error(`building ${id} is not drawn`);
  const p = await page.evaluate(async ([x, y, z]) => (await window.cityCouncil.camera).project(x, y, z), [top.x, top.y - 1, top.z] as const);
  await page.mouse.move(p.x, p.y, { steps: 4 });
  await expect(page.locator("#building-readout")).toHaveAttribute("data-building", String(id));
}

/** The figures of one thing's card in the trade panel, in thousandths of a load. */
const ROW_KEYS = ["need", "made", "used", "imported", "exported", "unmet", "unsold"] as const;
async function row(page: Page, good: "materials" | "goods"): Promise<Record<(typeof ROW_KEYS)[number], number>> {
  const r = page.locator(`#trade-goods .trade-good[data-good="${good}"]`);
  const out = { need: 0, made: 0, used: 0, imported: 0, exported: 0, unmet: 0, unsold: 0 };
  for (const key of ROW_KEYS) out[key] = Number(await r.getAttribute(`data-${key}`));
  return out;
}

test.use({ viewport: { width: 1280, height: 800 } });

test("the trade panel reads all goods imported in a town with no industry, and a shop's readout says so", async ({ page }, info) => {
  test.setTimeout(240_000);
  const city = buildTown(NO_INDUSTRY, 1);
  const shop = pick(city, isShop);
  expect(shop.line).toBe("Goods in this area: all imported");
  await openCity(page, city, { query: "webgl", name: "no industry" });
  await look(page);

  await page.locator("#trade-toggle").click();
  const panel = page.locator("#trade-panel");
  await expect(panel).toBeVisible();
  await expect(page.locator("#trade-goods")).toHaveAttribute("data-state", "open");
  const goods = await row(page, "goods");
  expect(goods.need).toBeGreaterThan(0);
  expect(goods.made).toBe(0);
  expect(goods.imported).toBe(goods.need);
  expect(goods.exported).toBe(0);
  await expect(page.locator('.trade-good[data-good="goods"] .share')).toHaveText("100% imported");
  await expect(page.locator('.trade-good[data-good="goods"] .in dd')).toHaveText(loadsShort(goods.need));
  await expect(page.locator('.trade-good[data-good="materials"] .share')).toHaveText("none needed");
  await shot(page, info, "1-panel-no-industry");

  // Escape closes it, and focus goes back to its button.
  await page.locator("#trade-panel .trade-close").focus();
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(page.locator("#trade-toggle")).toBeFocused();

  await hover(page, shop.id);
  await expect(page.locator("#building-supply")).toHaveText(shop.line);
  await expect(page.locator("#building-trade-hint")).toHaveText("Click for the trade panel");
  await shot(page, info, "2-shop-readout");
  // A click on the shop opens the trade panel. From above the cars, so it cannot pick a truck delivering goods (#957).
  await lookAboveCars(page);
  await hover(page, shop.id);
  await page.mouse.down();
  await page.mouse.up();
  await expect(panel).toBeVisible();
  await expect(page.locator("#car-panel")).toHaveCount(0);
});

test("the trade panel reads goods exported in a town with industry, and the factory, plant and shop readouts say where theirs come from and go", async ({ page }, info) => {
  test.setTimeout(240_000);
  const city = industryTown();
  const factory = pick(city, isFactory);
  const plant = pick(city, isPlant);
  const shop = pick(city, isShop);
  await info.attach("picks", { body: JSON.stringify({ factory, plant, shop }), contentType: "application/json" });
  // The raw materials it imports come in as freight on the avenue from the connection, and the traffic overlay colours by volume, freight in it.
  const piece = avenue(city)[0];
  if (!piece) throw new Error("no avenue");
  let inbound = 0;
  for (let p = 0; p < PERIODS.length; p++) {
    const freight = trafficFreight(city, piece.seg, p, piece.inbound);
    expect(trafficVolume(city, piece.seg, p, piece.inbound)).toBeGreaterThanOrEqual(freight);
    inbound += freight;
  }
  expect(inbound).toBeGreaterThan(0);
  await openCity(page, city, { query: "webgl", name: "with industry" });
  await look(page);

  await page.locator("#trade-toggle").click();
  await expect(page.locator("#trade-goods")).toHaveAttribute("data-state", "open");
  const goods = await row(page, "goods");
  const materials = await row(page, "materials");
  expect(goods.made).toBeGreaterThan(0);
  expect(goods.exported).toBeGreaterThan(0);
  expect(materials.made).toBeGreaterThan(0);
  await shot(page, info, "3-panel-exports");
  // Each card draws its share imported by month in place, from the statistics history, with the statistics panel left shut.
  const trend = page.locator('.trade-good[data-good="goods"] .trade-trend');
  await expect(trend).toHaveAttribute("data-samples", /^(?:[2-9]|\d{2,})$/);
  await expect(trend.locator("path")).toHaveAttribute("d", /^M/);
  await expect(page.locator("#stats-panel")).toBeHidden();
  // The panel fits its column: nothing scrolls sideways.
  expect(await page.locator("#trade-panel").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.locator("#trade-toggle").click();
  await expect(page.locator("#trade-panel")).toBeHidden();

  for (const [name, b] of [["factory", factory], ["plant", plant], ["shop", shop]] as const) {
    await hover(page, b.id);
    await expect(page.locator("#building-supply")).toHaveText(b.line);
    await shot(page, info, `4-${name}-readout`);
  }
  expect(factory.line).toMatch(/^Raw materials in this area: /);
  expect(plant.line).toMatch(/^Raw materials from this area: /);
  expect(shop.line).toMatch(/^Goods in this area: /);
});

test("the trade panel says so when no road reaches an outside connection, with what is unmet in place of zeros", async ({ page }, info) => {
  test.setTimeout(240_000);
  const city = industryTown();
  cutOff(city);
  const shop = pick(city, isShop);
  expect(shop.line).toMatch(/unmet, no road out$/);
  await openCity(page, city, { query: "webgl", name: "cut off" });
  await look(page);

  await page.locator("#trade-toggle").click();
  await expect(page.locator("#trade-goods")).toHaveAttribute("data-state", "cutOff");
  await expect(page.locator("#trade-cut-off")).toHaveText("Nothing came in or went out: no road from the city's industry and shops reaches an outside connection.");
  await expect(page.locator('.trade-good[data-good="goods"] .in dt')).toHaveText("Unmet");
  await expect(page.locator('.trade-good[data-good="goods"] .out dt')).toHaveText("Unsold");
  const goods = await row(page, "goods");
  expect(goods.imported + goods.exported).toBe(0);
  expect(goods.unmet + goods.unsold).toBeGreaterThan(0);
  await shot(page, info, "5-panel-cut-off");
  await page.locator("#trade-toggle").click();

  await hover(page, shop.id);
  await expect(page.locator("#building-supply")).toHaveText(shop.line);
  await shot(page, info, "6-shop-cut-off");
});
