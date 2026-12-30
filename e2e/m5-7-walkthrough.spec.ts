import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import {
  BUILDING_TYPES,
  LEDGER_LINES,
  OUTSIDE_DESTINATION,
  PROTOCOL_VERSION,
  SNAPSHOT_VERSION,
  TIME_BALANCE,
  TRADE_FIGURES,
  buildingTrafficZone,
  deserialize,
  generateTerrain,
  hashState,
  heightAt,
  replayFrom,
  type LogEntry,
  type SimState,
} from "../packages/sim/src/index";
import { FULL_DEMAND, holdDemand } from "../packages/sim/test/demand-helper";
import { TRAFFIC_SCALE } from "../packages/client/src/render/config";
import { chainRole, supplyOf } from "../packages/client/src/ui/trade-lines";
import { M5_7_STATE } from "./browser-state";
import { clickCar, setSpeed } from "./cars-steps";
import { cityReady, frames, hideNotes, openCity, settingsButton, settle } from "./helpers";
import { INDUSTRY_ROW, NORTH_EDGE_Z, SEED, SOUTH_EDGE_Z, SPACING, STUB, VERSION_52_FREE_COLS, X0, Z0, blockZone, industryTownFile, townBase, tradeTownFile, versionFiftyTwoFile } from "./m5-7-walkthrough-city";
import { TOWERS_Z, middleOf, northboundOf, ratioOf, trafficTownFile } from "./traffic-town";

// The M5.7 exit test from docs/milestones/M5_7.md (issue M5.7-19, #961), as
// one walkthrough a player could do by hand, run once on WebGPU (when the
// browser has an adapter) and once on the `?webgl` fallback, in the
// `walkthrough` project: against the production build or, with BASE_URL,
// the public address.
//
// It opens the towns of m5-7-walkthrough-city.ts, built and grown in Node
// from commands: the trade town, homes, shops and offices with no industry
// (steps 1 to 3), the traffic overlay's town, whose one avenue between two
// districts runs far over capacity in the morning (steps 7 to 10), and the
// industry town, the trade town with its north row zoned for industry, which
// exports (steps 4 to 6 and 11 to 13). The industry town comes last so that
// step 12 reloads and step 13 replays the session that cut its road and put
// it back. Step 13 then opens a version 52 save.
//
// The page holds every demand bar full (`M5_7_STATE`), as Node grew the
// towns, so step 3's industry grows within days and step 13 replays the
// whole log under the same hold. Right after opening a town, the walkthrough
// holds the worker's clock and runs the sim at 1x on it: the sim steps only
// when a step advances it, so a trade figure, a tax or a colour read twice
// is read on the same tick, and the outcome does not depend on the runner's
// speed. The cars' clock stands still from the start (`frozenClock`), and
// the steps that look at vehicles drive it by hand.
//
// Steps 13 to 15's sim tests run in CI beside it: trade-money.test.ts,
// plants-save.test.ts, trade-fixtures.test.ts and the traffic model's tests
// (routing-settles, junction-load, spill-back, turn-delay, freight-trips).
// Screenshots of each step land in walkthrough-screenshots/m5-7-<backend>/
// and are attached to the report.
//
// Step 11 holds the industrial street against the offices' street. The exit
// test said a shop district, but shopping puts 45% of its trips at midday
// (traffic.json, `periods.share.shopping`), so the close-out changed it to
// an office district, whose commutes keep today's shares (M5.7-09).

type Vec3 = readonly [number, number, number];
interface Stretch {
  seg: number;
  from: number;
  to: number;
}
interface Vehicle {
  id: number;
  pop: number;
  trip: number;
  origin: number;
  destination: number;
  x: number;
  y: number;
  z: number;
  seg: number;
  seconds: number;
  duration: number;
  stretches: Stretch[];
  truck: { from: number; to: number; load: number } | null;
}
interface Way {
  dir: number;
  volume: number | null;
  average: number | null;
  capacity: number;
}
declare const window: {
  cityCouncil: {
    mirror: {
      state: {
        tick: number;
        roads: { segFlags: ArrayLike<number>; segA: ArrayLike<number>; segB: ArrayLike<number>; nodeX: ArrayLike<number>; nodeZ: ArrayLike<number> };
        budget: { lastMonth: ArrayLike<number> };
        buildings: { flags: ArrayLike<number>; type: ArrayLike<number>; builtAt: ArrayLike<number> };
        traffic: { tradeTotals: ArrayLike<number> };
      } | null;
      segmentWays(seg: number, period: number): Way[];
    };
    sendCommand(type: string, payload: unknown): { ok: boolean; reason?: string } | Promise<{ ok: boolean; reason?: string }>;
    holdClock(): Promise<number>;
    advance(steps: number): Promise<number>;
    releaseClock(): Promise<number>;
    downloadCity(): Promise<{ hash: string; tick: number }>;
    saves: { status: { city: { id: string }; loadedFrom: string; notice: string | null } | null };
    renderStatus(): { backend: string } | null;
    cars(): { asks: number; asking: boolean; filled: boolean; queues: { seg: number; dir: number; load: number; want: number; have: number }[]; cars: Vehicle[] };
    freezeClock(at?: number): void;
    resetCars(): void;
    driveCars(seconds: number): void;
    view: Promise<{
      buildingTop(id: number): { x: number; y: number; z: number } | null;
      trafficTexel(seg: number, dir?: number): [number, number, number, number] | null;
      trafficShown(): boolean;
      smoke(): { sources: number; puffs: number } | null;
      yardGoodsCounts(): { trailers: number; containers: number };
    }>;
    camera: Promise<{ rig: { setPose(position: Vec3, target: Vec3): void; pose: { target: { x: number; z: number } } }; project(x: number, y: number, z: number): { x: number; y: number } }>;
  };
};
declare const document: { body: { dataset: Record<string, string | undefined> } };
declare const navigator: { gpu?: { requestAdapter(): Promise<unknown> } };

const VIEWPORT = { width: 1280, height: 800 };
test.use({ viewport: VIEWPORT, storageState: M5_7_STATE });
// Four towns opened, game days stepped on each, a preset changed, a reload and a fifth town, on a machine that may
// have no GPU. 26 minutes is a third of the walkthrough-m5-7 job's 80, so a test that times out twice still leaves
// its job time to report (issue #228, scripts/check-e2e-timeouts.mjs).
test.setTimeout(1_560_000);

const SCREENSHOTS = "walkthrough-screenshots";
const DAY = TIME_BALANCE.ticksPerDay;
const terrain = generateTerrain(SEED);
const groundAt = (x: number, z: number): number => Math.max(heightAt(terrain, x, z), terrain.waterLevel);
const TAX_INDUSTRIAL = LEDGER_LINES.indexOf("taxIndustrial");
const MORNING = 0;
const MIDDAY = 1;
const EVENING = 2;
const FACTORY_TYPES = BUILDING_TYPES.flatMap((t, i) => (t.makes === "goods" ? [i] : []));
const PLANT_TYPES = BUILDING_TYPES.flatMap((t, i) => (t.makes === "materials" ? [i] : []));

interface Variant {
  name: "webgpu" | "webgl";
  query: string;
}
const WEBGPU = { name: "webgpu", query: "" } as const satisfies Variant;
const WEBGL = { name: "webgl", query: "webgl" } as const satisfies Variant;

// ---- The page ----

async function shot(page: Page, info: TestInfo, dir: string, name: string): Promise<void> {
  mkdirSync(join(SCREENSHOTS, dir), { recursive: true });
  const path = join(SCREENSHOTS, dir, `${name}.png`);
  await frames(page, 2);
  const body = await page.screenshot({ path });
  await info.attach(name, { body, contentType: "image/png" });
}

/** Points the camera down at (x, z) from `height` up and `back` times that to the south, and waits until it is drawn. */
async function look(page: Page, x: number, z: number, height: number, back = 0.6): Promise<void> {
  const g = groundAt(x, z);
  await page.evaluate(async ([p, t]) => (await window.cityCouncil.camera).rig.setPose(p, t), [[x, g + height, z + height * back], [x, g, z]] as const);
  await settle(page, { timeout: 300_000 });
  await frames(page, 2);
}

async function screenAt(page: Page, x: number, y: number, z: number): Promise<{ x: number; y: number }> {
  return page.evaluate(async ([x, y, z]) => (await window.cityCouncil.camera).project(x, y, z), [x, y, z] as const);
}

/** Every tool off and the pointer out of the way. */
async function away(page: Page): Promise<void> {
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.mouse.move(10, 400);
  await frames(page, 3);
}

const tickOf = async (page: Page): Promise<number> => (await page.evaluate(() => window.cityCouncil.mirror.state?.tick)) ?? 0;
const advance = (page: Page, n: number) => page.evaluate((n) => window.cityCouncil.advance(n), n);
const trafficFrom = (page: Page) => page.evaluate(() => Number(document.body.dataset["trafficFrom"] ?? -1));

/** Steps the held clock to `tick`, a game day at a time. */
async function advanceTo(page: Page, tick: number): Promise<void> {
  for (let now = await tickOf(page); now < tick; now = await tickOf(page)) await advance(page, Math.min(DAY, tick - now));
}

/**
 * Steps the held clock until an assignment has landed on the page that started after tick `since`, the next to
 * land unless given: a job copies the city when it starts, so one in flight when a road changed lands without it.
 */
async function untilLanded(page: Page, since?: number): Promise<void> {
  const after = since ?? (await trafficFrom(page));
  for (let k = 0; k < 8 && (await trafficFrom(page)) <= after; k++) await advance(page, DAY / 2);
  await expect.poll(() => trafficFrom(page), { timeout: 120_000 }).toBeGreaterThan(after);
}

/** Sends a command with the clock held, runs the one step that applies it, and returns its outcome. */
async function heldCommand(page: Page, type: string, payload: unknown): Promise<{ ok: boolean; reason?: string }> {
  return page.evaluate(async ([type, payload]) => {
    const result = window.cityCouncil.sendCommand(type, payload);
    await window.cityCouncil.advance(1);
    return result;
  }, [type, payload] as const);
}

/**
 * Opens `bytes` on the variant's backend at Low with the worker's clock held from the page's start (`heldclock`), so
 * a town saved running steps no tick while the page loads, checks it drew on the backend asked for, and runs it at 1x
 * on the held clock.
 */
async function openTown(page: Page, info: TestInfo, variant: Variant, bytes: Uint8Array, name: string, opened?: () => Promise<void>): Promise<"webgpu" | "webgl2"> {
  await openCity(page, bytes, { query: [variant.query, "heldclock", "preset=low"].filter((q) => q !== "").join("&"), name, timeout: 300_000 });
  expect(await tickOf(page), "no tick passed while the page opened").toBe(deserialize(Uint8Array.from(bytes)).header.tick);
  const hasWebGpu = await page.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter()));
  // CI starts Chromium with a software WebGPU adapter (playwright.config.ts).
  if (variant.name === "webgpu" && process.env["CI"]) expect(hasWebGpu, "CI must have a WebGPU adapter").toBe(true);
  const want = variant.name === "webgpu" && hasWebGpu ? "webgpu" : "webgl2";
  if (variant.name === "webgpu" && !hasWebGpu) info.annotations.push({ type: "backend", description: "no WebGPU adapter in this browser; ran on the WebGL 2 fallback" });
  expect((await page.evaluate(() => window.cityCouncil.renderStatus()))?.backend).toBe(want);
  await page.evaluate(() => window.cityCouncil.holdClock());
  await opened?.();
  expect(await heldCommand(page, "SetSpeed", { speed: 1 })).toMatchObject({ ok: true });
  await expect(page.locator("#sim-speed")).toHaveText("1x");
  await page.locator("#view").focus();
  return want;
}

/** The figures of one thing's card in the trade panel, in thousandths of a load. */
const ROW_KEYS = ["need", "made", "used", "imported", "exported", "unmet", "unsold"] as const;
type Row = Record<(typeof ROW_KEYS)[number], number>;
async function tradeRow(page: Page, good: "materials" | "goods"): Promise<Row> {
  const r = page.locator(`#trade-goods .trade-good[data-good="${good}"]`);
  const out = { need: 0, made: 0, used: 0, imported: 0, exported: 0, unmet: 0, unsold: 0 };
  for (const key of ROW_KEYS) out[key] = Number(await r.getAttribute(`data-${key}`));
  return out;
}
async function openTrade(page: Page): Promise<void> {
  if (await page.locator("#trade-panel").isVisible()) return;
  await page.locator("#trade-toggle").click();
  await expect(page.locator("#trade-panel")).toBeVisible();
}
async function closeTrade(page: Page): Promise<void> {
  if (!(await page.locator("#trade-panel").isVisible())) return;
  await page.locator("#trade-toggle").click();
  await expect(page.locator("#trade-panel")).toBeHidden();
}

/** Points at building `id` with no tool on and waits for its readout. */
async function hoverBuilding(page: Page, id: number): Promise<void> {
  const top = await page.evaluate(async (b) => (await window.cityCouncil.view).buildingTop(b), id);
  if (!top) throw new Error(`building ${id} is not drawn`);
  const p = await screenAt(page, top.x, top.y - 1, top.z);
  await page.mouse.move(p.x - 15, p.y - 15);
  await page.mouse.move(p.x, p.y, { steps: 4 });
  await expect(page.locator("#building-readout")).toHaveAttribute("data-building", String(id));
}

/** The live buildings on the page whose type is one of `types`, by id. */
const buildingsOf = (page: Page, types: readonly number[]) =>
  page.evaluate((types) => {
    const b = window.cityCouncil.mirror.state?.buildings;
    const out: number[] = [];
    if (!b) return out;
    for (let id = 0; id < b.flags.length; id++) if (((b.flags[id] ?? 0) & 1) !== 0 && types.includes(b.type[id] ?? -1)) out.push(id);
    return out;
  }, types);

/** Each live building as `id@builtAt`, and the ids of those abandoned (flag 4). */
const standing = (page: Page) =>
  page.evaluate(() => {
    const b = window.cityCouncil.mirror.state?.buildings;
    const alive: string[] = [];
    const closed: number[] = [];
    if (!b) return { alive, closed };
    for (let id = 0; id < b.flags.length; id++) {
      const f = b.flags[id] ?? 0;
      if ((f & 1) === 0) continue;
      alive.push(`${id}@${b.builtAt[id]}`);
      if ((f & 4) !== 0) closed.push(id);
    }
    return { alive, closed };
  });

/** The live segment ids whose ends are both on the line z = `z`, inside the quarter. */
const streetAlong = (page: Page, z: number) =>
  page.evaluate(
    ([z, x0, x1]) => {
      const r = window.cityCouncil.mirror.state?.roads;
      const out: number[] = [];
      if (!r) return out;
      for (let s = 0; s < r.segFlags.length; s++) {
        if (((r.segFlags[s] ?? 0) & 1) === 0) continue;
        const a = r.segA[s] ?? 0;
        const b = r.segB[s] ?? 0;
        const xs = [r.nodeX[a] ?? 0, r.nodeX[b] ?? 0];
        if (r.nodeZ[a] === z && r.nodeZ[b] === z && Math.min(...xs) >= x0 - 1 && Math.max(...xs) <= x1 + 1) out.push(s);
      }
      return out;
    },
    [z, X0, X0 + 4 * SPACING] as const,
  );

/** How many live segments run from the stub toward the quarter along x = STUB.x. */
const streetToStub = (page: Page) =>
  page.evaluate(
    ([x, z0, z1]) => {
      const r = window.cityCouncil.mirror.state?.roads;
      let n = 0;
      for (let s = 0; s < (r?.segFlags.length ?? 0); s++) {
        if (!r || ((r.segFlags[s] ?? 0) & 1) === 0) continue;
        const a = r.segA[s] ?? 0;
        const b = r.segB[s] ?? 0;
        const zs = [r.nodeZ[a] ?? 0, r.nodeZ[b] ?? 0];
        if (r.nodeX[a] === x && r.nodeX[b] === x && Math.min(...zs) >= z0 && Math.max(...zs) <= z1) n++;
      }
      return n;
    },
    [STUB.x, STUB.z, Z0] as const,
  );

/** Cars' worth on `segs` in `period`, both ways together, by today's figure. */
const volumeOn = (page: Page, segs: readonly number[], period: number) =>
  page.evaluate(
    ([segs, period]) => segs.reduce((sum, s) => sum + window.cityCouncil.mirror.segmentWays(s, period).reduce((n, w) => n + (w.volume ?? 0), 0), 0),
    [segs, period] as const,
  );

/** Fills the view with vehicles with the cars' clock standing, then drives it a few seconds at a time until `wanted` picks some. */
async function vehiclesIn(page: Page, wanted: (v: Vehicle) => boolean, each: (v: Vehicle) => void = () => undefined, tries = 60): Promise<Vehicle[]> {
  await page.evaluate(() => window.cityCouncil.resetCars());
  await page.waitForFunction(() => {
    const c = window.cityCouncil.cars();
    return c.asks > 0 && !c.asking && c.filled;
  }, null, { timeout: 120_000 });
  for (let k = 0; k < tries; k++) {
    const all = await page.evaluate(() => window.cityCouncil.cars().cars);
    all.forEach(each);
    const found = all.filter(wanted);
    if (found.length > 0) return found;
    await page.evaluate(() => window.cityCouncil.driveCars(3));
  }
  return [];
}

/** The metres of road `path` drives in both directions, the most of any one stretch. */
function retraced(path: readonly Stretch[]): number {
  let most = 0;
  for (let i = 0; i < path.length; i++) {
    for (let j = i + 1; j < path.length; j++) {
      const p = path[i] as Stretch;
      const q = path[j] as Stretch;
      if (p.seg !== q.seg || p.to >= p.from === q.to >= q.from) continue;
      most = Math.max(most, Math.min(Math.max(p.from, p.to), Math.max(q.from, q.to)) - Math.max(Math.min(p.from, p.to), Math.min(q.from, q.to)));
    }
  }
  return most;
}

/** The colour step the side of `seg` driven `dir` is drawn in, by its texel, or "none" for the road's own colour. */
function stepOfTexel(texel: readonly number[] | null): string {
  if (!texel || texel[3] === 0) return "none";
  const linear = (hex: number) => [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255].map((c) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4));
  return TRAFFIC_SCALE.steps.find((s) => linear(s.colour).every((v, k) => Math.abs(v - (texel[k] ?? 0)) < 1e-5))?.label ?? "unknown";
}

/** The first live building in `city` of one of `types` whose readout has a supply line, with the line, worked out in Node from the city's own figures. */
function pick(city: SimState, types: readonly number[]): { id: number; line: string } {
  const b = city.buildings;
  for (let id = 0; id < b.type.length; id++) {
    if (((b.flags[id] ?? 0) & 5) !== 1 || !types.includes(b.type[id] ?? -1)) continue;
    const zone = buildingTrafficZone(city, id);
    const line = supplyOf(b.type[id] ?? 0, zone < 0 ? undefined : city.traffic.trade.subarray(zone * TRADE_FIGURES, (zone + 1) * TRADE_FIGURES));
    if (line) return { id, line };
  }
  throw new Error("no such building with a supply line");
}
const SHOP_TYPES = BUILDING_TYPES.flatMap((t, i) => (t.zone === "commercial" && chainRole(i) !== null ? [i] : []));

/** The page's city as a file, read back in Node: the state and the whole command log. */
async function download(page: Page, info: TestInfo, name: string): Promise<{ state: SimState; tick: number; log: LogEntry[] }> {
  const [file] = await Promise.all([page.waitForEvent("download"), page.evaluate(() => window.cityCouncil.downloadCity())]);
  const path = info.outputPath(name, file.suggestedFilename());
  await file.saveAs(path);
  const { header, state, pagedLog } = deserialize(new Uint8Array(readFileSync(path)));
  return { state, tick: header.tick, log: [...pagedLog, ...state.log] };
}

// ---- The walkthrough ----

async function tradeTownSteps(page: Page, info: TestInfo, variant: Variant, dir: string): Promise<void> {
  const bytes = tradeTownFile();
  const city = deserialize(bytes).state;
  const shop = pick(city, SHOP_TYPES);
  const centre = { x: X0 + 2 * SPACING, z: Z0 + 2 * SPACING };
  let goodsBefore: Row = { need: 0, made: 0, used: 0, imported: 0, exported: 0, unmet: 0, unsold: 0 };

  await test.step("1. the town with no industry: the trade panel shows all its goods imported, and a shop's readout says so", async () => {
    await openTown(page, info, variant, bytes, "M5.7 trade town");
    await look(page, centre.x, centre.z, 420, 0.75);
    await openTrade(page);
    await expect(page.locator("#trade-goods")).toHaveAttribute("data-state", "open");
    goodsBefore = await tradeRow(page, "goods");
    expect(goodsBefore.need).toBeGreaterThan(0);
    expect(goodsBefore.made).toBe(0);
    expect(goodsBefore.imported).toBe(goodsBefore.need);
    expect(goodsBefore.exported).toBe(0);
    await expect(page.locator('.trade-good[data-good="goods"] .share')).toHaveText("100% imported");
    await shot(page, info, dir, "01-trade-panel-all-imported");
    await closeTrade(page);
    expect(shop.line).toBe("Goods in this area: all imported");
    await hoverBuilding(page, shop.id);
    await expect(page.locator("#building-supply")).toHaveText(shop.line);
    await shot(page, info, dir, "01-shop-readout");
    await away(page);
  });

  await test.step("2. at the outside connection, trucks come in on the stub and drive to the shops; one's card says what it carries, where it came in, where it goes, and that it stands for no resident", async () => {
    await look(page, STUB.x, STUB.z + 200, 160, 0.9);
    await page.evaluate(() => window.cityCouncil.freezeClock());
    const inbound = await vehiclesIn(page, (v) => v.truck !== null && v.origin >= OUTSIDE_DESTINATION && v.truck.from === -1);
    expect(inbound.length, "a truck driving in from the connection").toBeGreaterThan(0);
    await page.mouse.move(640, 20);
    await shot(page, info, dir, "02-truck-coming-in");
    await setSpeed(page, 0);
    const panel = page.locator("#car-panel");
    let clicked = false;
    const ids = new Set(inbound.map((t) => t.id));
    for (const t of inbound) {
      const opened = await clickCar(page, t.id);
      if (opened && ids.has(opened.id) && (await panel.getAttribute("data-truck")) === "true") {
        clicked = true;
        break;
      }
    }
    expect(clicked, "a truck was clicked").toBe(true);
    await expect(panel).toHaveAttribute("data-truck", "true");
    await expect(panel.locator("h2")).toHaveText("Truck");
    await expect(page.locator("#car-load")).toHaveText("Goods");
    await expect(page.locator("#car-going")).toHaveText("Bringing goods into the city");
    await expect(page.locator("#car-origin .car-place-name")).toHaveText("North map edge");
    await expect(page.locator("#car-destination")).toHaveCount(1);
    // No resident: a truck's card has no one in it.
    await expect(page.locator("#car-pop")).toHaveCount(0);
    await shot(page, info, dir, "02-truck-card");
    await page.keyboard.press("Escape");
    await setSpeed(page, 1);
    await away(page);
  });

  await test.step("3. industry zoned beside the town grows plants and factories, the goods imported fall, a factory's readout names where its raw materials come from, and the month's industrial tax beats the month before's", async () => {
    // The north row, left empty, zoned industrial a block at a time, as the zone tool sends it.
    for (let col = 0; col < 4; col++) expect(await heldCommand(page, "ZoneCells", blockZone(col, INDUSTRY_ROW, "industrial"))).toMatchObject({ ok: true });
    const zonedAt = await tickOf(page);
    // The month that closes first had a day or so of industry in it; the next has all of it.
    const firstClose = (TRADE_DAYS_CLOSE + 1) * DAY;
    expect(zonedAt).toBeLessThan(firstClose);
    let plants: number[] = [];
    let factories: number[] = [];
    for (let day = 0; day < 15 && (plants.length === 0 || factories.length === 0); day++) {
      await advance(page, DAY);
      plants = await buildingsOf(page, PLANT_TYPES);
      factories = await buildingsOf(page, FACTORY_TYPES);
    }
    expect(plants.length, "materials plants went up").toBeGreaterThan(0);
    expect(factories.length, "factories went up").toBeGreaterThan(0);
    // A few game days more for people to take the new jobs, and a landing that counts them.
    await advanceTo(page, (await tickOf(page)) + 4 * DAY);
    await untilLanded(page);
    await look(page, X0 + 2 * SPACING, Z0 + SPACING, 360, 0.75);
    await openTrade(page);
    const goods = await tradeRow(page, "goods");
    expect(goods.made).toBeGreaterThan(0);
    expect(goods.imported).toBeLessThan(goodsBefore.imported);
    await shot(page, info, dir, "03-trade-panel-imports-fall");
    await closeTrade(page);
    // A factory with people in it: its readout says where its raw materials come from, and the share imported.
    // Preferably one whose zone imports a share, so the line names both; on a tie, the first with any line.
    let read = "";
    let readId = -1;
    for (const id of await buildingsOf(page, FACTORY_TYPES)) {
      try {
        await hoverBuilding(page, id);
      } catch {
        continue;
      }
      const line = (await page.locator("#building-supply").textContent({ timeout: 2_000 }).catch(() => "")) ?? "";
      if (!/^Raw materials in this area: /.test(line)) continue;
      if (read === "" || /imported/.test(line)) {
        read = line;
        readId = id;
      }
      if (/\d+% .*imported/.test(line)) break;
    }
    expect(read).toMatch(/^Raw materials in this area: (all (from the city|imported)|\d+% .*)$/);
    await hoverBuilding(page, readId);
    info.annotations.push({ type: "step 3 readout", description: read });
    await shot(page, info, dir, "03-factory-readout");
    await away(page);
    // The ledger: January, which closed a day after the industry was zoned, before any of it had people at work, and
    // February, which had all of it. The page is past January's close and short of February's here.
    const now = await tickOf(page);
    expect(now).toBeGreaterThan(firstClose);
    expect(now).toBeLessThan((TRADE_DAYS_CLOSE + 1 + 28) * DAY);
    const first = await page.evaluate((line) => window.cityCouncil.mirror.state?.budget.lastMonth[line] ?? NaN, TAX_INDUSTRIAL);
    await advanceTo(page, (TRADE_DAYS_CLOSE + 1 + 28) * DAY + 5);
    await page.locator("#treasury").click();
    const row = page.locator('#budget-ledger tr[data-line="taxIndustrial"]');
    await expect(row).toBeVisible();
    const second = Number(await row.getAttribute("data-last"));
    expect(second, `industrial tax: ${first} then ${second}`).toBeGreaterThan(first);
    info.annotations.push({ type: "step 3", description: `industrial tax by month: ${first} then ${second}; goods imported ${goodsBefore.imported} then ${goods.imported} thousandths of a load a day` });
    await shot(page, info, dir, "03-ledger-industrial-tax");
    await page.keyboard.press("Escape");
    await away(page);
  });
}

/** The trade town is saved on day 30; its first month closes at the end of day 31. */
const TRADE_DAYS_CLOSE = 30;

async function jamSteps(page: Page, info: TestInfo, variant: Variant, dir: string): Promise<void> {
  const { bytes, state, avenue } = trafficTownFile();
  const north = northboundOf(state, avenue);
  const mid = middleOf(state, avenue);
  expect(ratioOf(state, avenue, MORNING, north)).toBeGreaterThan(1.05);

  await test.step("7. the traffic overlay's readout gives today's figure and the average, and over several game days a road near a colour step keeps its colour", async () => {
    await openTown(page, info, variant, bytes, "M5.7 jammed district");
    await page.keyboard.press("Digit7");
    await expect(page.locator("#overlay-traffic")).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator(`#traffic-period-${MORNING}`)).toHaveAttribute("aria-pressed", "true");
    await expect.poll(() => page.evaluate(async () => (await window.cityCouncil.view).trafficShown())).toBe(true);
    const today: Record<string, string[]> = {};
    const drawn: Record<string, string[]> = {};
    const DAYS = TRAFFIC_SCALE.average.days + 2;
    for (let day = 0; day < DAYS; day++) {
      await untilLanded(page);
      const read = await page.evaluate(async (steps) => {
        const view = await window.cityCouncil.view;
        const mirror = window.cityCouncil.mirror;
        const out: [string, number, [number, number, number, number] | null][] = [];
        for (let seg = 0; seg < (mirror.state?.roads.segFlags.length ?? 0); seg++) {
          for (const way of mirror.segmentWays(seg, 0)) {
            if (way.volume === null || way.volume <= 0 || way.capacity <= 0) continue;
            out.push([`${seg}:${way.dir}`, way.volume / way.capacity, view.trafficTexel(seg, way.dir)]);
          }
        }
        void steps;
        return out;
      }, 0);
      for (const [key, ratio, texel] of read) {
        let plain = TRAFFIC_SCALE.steps[0]?.label ?? "";
        for (const s of TRAFFIC_SCALE.steps) if (ratio >= s.from) plain = s.label;
        (today[key] ??= []).push(plain);
        (drawn[key] ??= []).push(stepOfTexel(texel));
      }
    }
    const changes = (list: readonly string[]) => list.reduce((n, s, i) => (i > 0 && s !== list[i - 1] ? n + 1 : n), 0);
    const keys = Object.keys(today).filter((k) => today[k]?.length === DAYS);
    const swinging = keys.reduce<string | null>((best, k) => (best === null || changes(today[k] ?? []) > changes(today[best] ?? []) ? k : best), null);
    expect(swinging, "no road was routed every day").not.toBe(null);
    const flipsToday = keys.reduce((n, k) => n + changes(today[k] ?? []), 0);
    const flipsDrawn = keys.reduce((n, k) => n + changes(drawn[k] ?? []), 0);
    info.annotations.push({ type: "step 7", description: `${DAYS} game days, ${keys.length} ways: ${flipsToday} colour changes by today's figure, ${flipsDrawn} drawn; road ${swinging}: ${today[swinging ?? ""]?.join(", ")} by today's figure, drawn ${drawn[swinging ?? ""]?.join(", ")}` });
    expect(changes(today[swinging ?? ""] ?? []), "no road's figure crossed a step").toBeGreaterThan(1);
    expect(new Set(drawn[swinging ?? ""]).size, `road ${swinging} changed colour`).toBe(1);
    // Drawn in a colour of the scale, not the road's own or one the spec does not know.
    const labels = TRAFFIC_SCALE.steps.map((s) => s.label);
    expect(labels).toContain(drawn[swinging ?? ""]?.[0]);
    expect(flipsDrawn).toBeLessThan(flipsToday / 2);
    // The readout over that road.
    const [seg, way] = (swinging ?? "0:0").split(":").map(Number) as [number, number];
    const m = middleOf(state, seg);
    await look(page, m.x, m.z + 60, 320);
    const at = await screenAt(page, m.x, groundAt(m.x, m.z), m.z);
    await page.mouse.move(at.x, at.y, { steps: 4 });
    const readout = page.locator("#traffic-readout");
    await expect(readout).toHaveAttribute("data-segment", String(seg));
    const line = readout.locator(`.detail[data-dir="${way}"]`);
    await expect(line).toContainText(/(cars|trucks?) today/);
    await expect(line).toContainText(`on average over the last ${TRAFFIC_SCALE.average.days} days`);
    expect(Number(await readout.getAttribute("data-average"))).toBeGreaterThan(0);
    await shot(page, info, dir, "07-readout-today-and-average");
  });

  await test.step("8. the bottleneck list lists the stretches most over capacity, worst first, and a click moves the camera to the avenue and marks it", async () => {
    await look(page, mid.x - 1500, mid.z + 1200, 900);
    const open = page.locator("#bottlenecks-open");
    await open.click();
    const list = page.locator("#bottleneck-list");
    await expect(list).toBeVisible();
    await expect(list).toHaveAttribute("data-period", String(MORNING));
    const entries = list.locator("li");
    expect(await entries.count()).toBeGreaterThan(0);
    const first = entries.first();
    expect(((await first.getAttribute("data-segments")) ?? "").split(",").map(Number)).toContain(avenue);
    await expect(first).toHaveAttribute("data-bound", "northbound");
    const scores = await entries.evaluateAll((li) => li.map((l) => (Number(l.getAttribute("data-ratio")) - 1) * Number(l.getAttribute("data-length"))));
    for (let i = 1; i < scores.length; i++) expect(scores[i] ?? 0).toBeLessThanOrEqual((scores[i - 1] ?? 0) + 1);
    // The avenue is one entry: its neighbouring segments are listed with it, not apart.
    const listed = await entries.evaluateAll((li) => li.map((l) => (l.getAttribute("data-segments") ?? "").split(",").map(Number)));
    expect(listed.filter((segs) => segs.includes(avenue))).toHaveLength(1);
    await page.mouse.move(5, 400);
    await shot(page, info, dir, "08-bottleneck-list");
    const segs = ((await first.getAttribute("data-segments")) ?? "").split(",").map(Number);
    await first.locator("button").click();
    await expect(first.locator("button")).toHaveAttribute("aria-pressed", "true");
    const target = await page.evaluate(async () => (await window.cityCouncil.camera).rig.pose.target);
    expect(Math.hypot(target.x - Number(await first.getAttribute("data-x")), target.z - Number(await first.getAttribute("data-z")))).toBeLessThan(2);
    await expect.poll(() => page.evaluate(() => document.body.dataset["bottleneckMarked"] ?? "")).toBe(segs.join(","));
    await settle(page, { timeout: 300_000 });
    await page.mouse.move(5, 400);
    await shot(page, info, dir, "08-avenue-marked");
    await list.locator(".close").click();
    await expect(list).toHaveCount(0);
  });

  await test.step("9. the avenue far over capacity is drawn as a queue, many more cars than under capacity, and a car in it shows the people it stands for", async () => {
    await page.keyboard.press("Digit7");
    await look(page, mid.x, mid.z, 220, 0.9);
    await page.evaluate(() => window.cityCouncil.freezeClock());
    const onAvenue = async () => {
      await page.evaluate(() => window.cityCouncil.resetCars());
      await page.waitForFunction(() => {
        const c = window.cityCouncil.cars();
        return c.asks > 0 && !c.asking && c.filled;
      }, null, { timeout: 120_000 });
      return page.evaluate(
        ([seg, way, x, z]) => {
          const report = window.cityCouncil.cars();
          const on = report.cars.filter((c) => {
            if (c.seg !== seg || Math.hypot(c.x - x, c.z - z) > 50) return false;
            const s = c.stretches.find((t) => t.seg === seg && Math.abs(t.to - t.from) > 1);
            return !!s && (s.to > s.from ? 0 : 1) === way;
          });
          return { ids: on.map((c) => c.id), queue: report.queues.find((q) => q.seg === seg && q.dir === way) ?? null, noPop: report.cars.filter((c) => c.pop < 0 && !c.truck).map((c) => c.id) };
        },
        [avenue, north, mid.x, mid.z] as const,
      );
    };
    const morning = await onAvenue();
    expect(morning.queue, "the avenue's northbound lanes are drawn as a queue in the morning").toBeTruthy();
    expect(morning.noPop, "every car stands for a pop").toEqual([]);
    await page.mouse.move(640, 20);
    await shot(page, info, dir, "09-queue-morning");
    // The same avenue in the evening peak, under capacity northbound.
    await page.keyboard.press("Digit7");
    await page.locator(`#traffic-period-${EVENING}`).click();
    await page.keyboard.press("Digit7");
    expect(ratioOf(state, avenue, EVENING, north)).toBeLessThan(1);
    const evening = await onAvenue();
    expect(evening.queue).toBeNull();
    info.annotations.push({ type: "step 9", description: `${morning.ids.length} cars north on the avenue's middle 100 m in the morning (queue ${morning.queue?.have} of ${morning.queue?.want} at ${(100 * (morning.queue?.load ?? 0)).toFixed(0)}%), ${evening.ids.length} in the evening` });
    expect(morning.ids.length).toBeGreaterThan(2 * Math.max(1, evening.ids.length));
    await page.mouse.move(640, 20);
    await shot(page, info, dir, "09-same-avenue-evening");
    // Back to the morning: a car in the queue, clicked with the game paused, shows its home and workplace.
    await page.keyboard.press("Digit7");
    await page.locator(`#traffic-period-${MORNING}`).click();
    await page.keyboard.press("Digit7");
    const again = await onAvenue();
    await setSpeed(page, 0);
    let opened = false;
    for (const id of again.ids.slice(0, 8)) {
      const car = await clickCar(page, id);
      if (car && car.seg === avenue) {
        opened = true;
        break;
      }
    }
    expect(opened, "a car in the queue was clicked").toBe(true);
    // A car, not a truck: it stands for a pop, whose people its card shows.
    await expect(page.locator("#car-panel")).not.toHaveAttribute("data-truck", "true");
    await expect(page.locator("#car-pop")).toHaveAttribute("data-pop", /^\d+$/);
    await expect(page.locator("#car-origin")).toHaveCount(1);
    await expect(page.locator("#car-destination")).toHaveCount(1);
    await shot(page, info, dir, "09-queued-car-card");
    await page.keyboard.press("Escape");
    await setSpeed(page, 1);
  });

  await test.step("10. a car followed from its lot never drives a stretch of road twice in opposite directions", async () => {
    // The towers' district, where the commutes start: the avenue runs 1.6 km to it since walking (M6-07).
    await look(page, mid.x, TOWERS_Z + 190, 260, 0.9);
    let seen = 0;
    const starting = await vehiclesIn(
      page,
      (v) => v.truck === null && v.seconds < 0.25 * v.duration && v.duration - v.seconds > 20,
      (v) => {
        seen++;
        expect(retraced(v.stretches), `car ${v.id} drives no stretch both ways`).toBeLessThan(0.5);
      },
    );
    expect(starting.length, "a car just out of its lot").toBeGreaterThan(0);
    await setSpeed(page, 0);
    let car: Vehicle | null = null;
    for (const v of starting) {
      car = (await clickCar(page, v.id)) as unknown as Vehicle | null;
      if (car) break;
    }
    expect(car, "a car was clicked").not.toBeNull();
    expect(retraced(car?.stretches ?? [])).toBeLessThan(0.5);
    await page.locator("#car-follow").click();
    await expect(page.locator("#car-panel")).toHaveAttribute("data-following", "true");
    await setSpeed(page, 1);
    await page.evaluate(() => window.cityCouncil.driveCars(10));
    await frames(page, 4);
    info.annotations.push({ type: "step 10", description: `${seen} vehicles looked at, none driving a stretch both ways; car ${car?.id} followed` });
    await shot(page, info, dir, "10-car-followed");
    await page.keyboard.press("Escape");
    await away(page);
  });
}

async function industrySteps(page: Page, info: TestInfo, variant: Variant, dir: string): Promise<void> {
  const bytes = industryTownFile();
  const centre = { x: X0 + 2 * SPACING, z: Z0 + 2 * SPACING };
  let link = { segments: [] as number[], ends: [] as number[][], types: ["street"] };

  await test.step("4. the town with more industry than its shops need: the trade panel shows goods exported, and trucks leave at the connection", async () => {
    await openTown(page, info, variant, bytes, "M5.7 industry town");
    await look(page, centre.x, centre.z, 420, 0.75);
    await openTrade(page);
    await expect(page.locator("#trade-goods")).toHaveAttribute("data-state", "open");
    const goods = await tradeRow(page, "goods");
    expect(goods.made).toBeGreaterThan(goods.need);
    expect(goods.exported).toBeGreaterThan(0);
    await shot(page, info, dir, "04-trade-panel-exports");
    await closeTrade(page);
    await look(page, STUB.x, STUB.z + 200, 160, 0.9);
    await page.evaluate(() => window.cityCouncil.freezeClock());
    const outbound = await vehiclesIn(page, (v) => v.truck !== null && v.destination >= OUTSIDE_DESTINATION && v.truck.to === -1);
    expect(outbound.length, "a truck driving out to the connection").toBeGreaterThan(0);
    await page.mouse.move(640, 20);
    await shot(page, info, dir, "04-truck-leaving");
  });

  await test.step("5. the road to the outside connection bulldozed: after the next landing no imports and no exports, every building still stands and none is closed; undone, the trade comes back", async () => {
    const segs = await page.evaluate(
      ([x, z0, z1]) => {
        const r = window.cityCouncil.mirror.state?.roads;
        const out: { seg: number; ends: number[] }[] = [];
        if (!r) return out;
        for (let s = 0; s < r.segFlags.length; s++) {
          if (((r.segFlags[s] ?? 0) & 1) === 0) continue;
          const a = r.segA[s] ?? 0;
          const b = r.segB[s] ?? 0;
          const ends = [r.nodeX[a] ?? 0, r.nodeZ[a] ?? 0, r.nodeX[b] ?? 0, r.nodeZ[b] ?? 0];
          if (ends[0] === x && ends[2] === x && Math.min(ends[1] ?? 0, ends[3] ?? 0) >= z0 && Math.max(ends[1] ?? 0, ends[3] ?? 0) <= z1) out.push({ seg: s, ends });
        }
        return out;
      },
      [STUB.x, STUB.z, Z0] as const,
    );
    expect(segs.length).toBeGreaterThan(0);
    link = { segments: segs.map((s) => s.seg), ends: segs.map((s) => s.ends), types: segs.map(() => "street") };
    const before = await standing(page);
    const cutAt = await tickOf(page);
    expect(await heldCommand(page, "BulldozeRoad", link)).toMatchObject({ ok: true });
    await untilLanded(page, cutAt);
    await look(page, centre.x, centre.z - 250, 520, 0.75);
    await openTrade(page);
    await expect(page.locator("#trade-goods")).toHaveAttribute("data-state", "cutOff");
    for (const good of ["materials", "goods"] as const) {
      const row = await tradeRow(page, good);
      expect(row.imported + row.exported, good).toBe(0);
    }
    await shot(page, info, dir, "05-cut-off");
    const after = await standing(page);
    // Every building that stood still stands, the same building, and none closed. The bars are held full, so a lot
    // or two may fill meanwhile.
    expect(before.alive.filter((b) => !after.alive.includes(b))).toEqual([]);
    expect(after.closed).toEqual([]);
    expect(before.closed).toEqual([]);
    // Undo, from the keyboard as a player would: the street is back, and with the next landing the trade.
    await closeTrade(page);
    await page.locator("#view").focus();
    const undoneAt = await tickOf(page);
    await page.keyboard.press("Control+KeyZ");
    await advance(page, 1);
    await expect.poll(async () => (await page.evaluate((segs) => segs.filter((s) => ((window.cityCouncil.mirror.state?.roads.segFlags[s] ?? 0) & 1) !== 0).length, link.segments)) + (await streetToStub(page))).toBeGreaterThan(0);
    await untilLanded(page, undoneAt);
    await openTrade(page);
    await expect(page.locator("#trade-goods")).toHaveAttribute("data-state", "open");
    expect((await tradeRow(page, "goods")).exported).toBeGreaterThan(0);
    await shot(page, info, dir, "05-undone-trade-back");
    await closeTrade(page);
  });

  await test.step("6. on the industrial street at Balanced, trailers at the docks, containers in the yards and steam from the stacks; at Low the trailers and containers and no steam", async () => {
    await look(page, X0 + 2 * SPACING, NORTH_EDGE_Z + SPACING / 2, 140, 0.8);
    const low = await page.evaluate(async () => {
      const view = await window.cityCouncil.view;
      return { goods: view.yardGoodsCounts(), smoke: view.smoke() };
    });
    expect(low.goods.trailers, "trailers at Low").toBeGreaterThan(0);
    expect(low.goods.containers, "containers at Low").toBeGreaterThan(0);
    expect(low.smoke?.sources ?? 0, "no steam at Low").toBe(0);
    await shot(page, info, dir, "06-industrial-street-low");
    await choosePreset(page, "balanced");
    await look(page, X0 + 2 * SPACING, NORTH_EDGE_Z + SPACING / 2, 140, 0.8);
    await page.evaluate(() => window.cityCouncil.driveCars(4));
    await frames(page, 4);
    const balanced = await page.evaluate(async () => {
      const view = await window.cityCouncil.view;
      return { goods: view.yardGoodsCounts(), smoke: view.smoke() };
    });
    expect(balanced.goods.trailers, "trailers at the docks").toBeGreaterThan(0);
    expect(balanced.goods.containers, "containers in the yards").toBeGreaterThan(0);
    expect(balanced.smoke?.sources ?? 0, "steam from the stacks").toBeGreaterThan(0);
    info.annotations.push({ type: "step 6", description: `Low: ${JSON.stringify(low)}; Balanced: ${JSON.stringify(balanced)}` });
    await shot(page, info, dir, "06-industrial-street-balanced");
    await choosePreset(page, "low");
  });

  await test.step("11. at midday the industrial street carries commuters, while the offices' street is quiet", async () => {
    const industrial = await streetAlong(page, NORTH_EDGE_Z);
    const offices = await streetAlong(page, SOUTH_EDGE_Z);
    expect(industrial.length).toBeGreaterThan(0);
    expect(offices.length).toBeGreaterThan(0);
    const share = async (segs: number[]) => {
      const morning = await volumeOn(page, segs, MORNING);
      const midday = await volumeOn(page, segs, MIDDAY);
      return { morning, midday, share: morning > 0 ? midday / morning : 0 };
    };
    const ind = await share(industrial);
    const off = await share(offices);
    info.annotations.push({ type: "step 11", description: `cars' worth, morning and midday: industrial street ${ind.morning.toFixed(1)} and ${ind.midday.toFixed(1)}, offices' street ${off.morning.toFixed(1)} and ${off.midday.toFixed(1)}` });
    expect(ind.midday).toBeGreaterThan(0);
    // The shifts: a larger share of the morning's traffic at midday on the industrial street than on the offices'. By
    // traffic.json's shares a factory job's commutes put 0.45 of a day's trips at midday where an office job's put
    // 0.33, about 1.4 times as much, and its freight half; through traffic on both streets narrows the gap. The page
    // holds the clock, so the figures are the same on every run.
    expect(ind.share).toBeGreaterThan(1.2 * off.share);
    await page.keyboard.press("Digit7");
    await page.locator(`#traffic-period-${MIDDAY}`).click();
    await expect(page.locator(`#traffic-period-${MIDDAY}`)).toHaveAttribute("aria-pressed", "true");
    await look(page, X0 + 2 * SPACING, Z0 + 2 * SPACING, 460, 0.75);
    await shot(page, info, dir, "11-midday");
    await page.keyboard.press("Digit7");
  });

  let saved = { hash: "", tick: 0 };
  await test.step("12. reload the page: the city, the trade figures and each road's figure for today are as they were; the overlay's average starts again", async () => {
    expect(await heldCommand(page, "SetSpeed", { speed: 0 })).toMatchObject({ ok: true });
    await page.evaluate(() => window.cityCouncil.releaseClock());
    await expect(page.locator("#sim-speed")).toHaveText("paused");
    await openTrade(page);
    const rows = { goods: await tradeRow(page, "goods"), materials: await tradeRow(page, "materials") };
    await closeTrade(page);
    const industrial = await streetAlong(page, NORTH_EDGE_Z);
    const figures = await page.evaluate((segs) => segs.map((s) => window.cityCouncil.mirror.segmentWays(s, 0).map((w) => w.volume)), industrial);
    // A way whose average over the days the page has seen is not today's figure, to find it today's alone after the reload.
    const averaged = await page.evaluate(() => {
      const mirror = window.cityCouncil.mirror;
      for (let seg = 0; seg < (mirror.state?.roads.segFlags.length ?? 0); seg++) {
        for (const w of mirror.segmentWays(seg, 0)) if (w.volume !== null && w.volume > 0 && w.average !== null && Math.abs(w.average - w.volume) > 1e-6) return { seg, dir: w.dir, volume: w.volume, average: w.average };
      }
      return null;
    });
    expect(averaged, "a way whose average differs from today's figure").not.toBeNull();
    const menu = page.getByRole("region", { name: "City menu" });
    await settingsButton(page, "City");
    await expect(menu).toBeVisible();
    const tick = await tickOf(page);
    await menu.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.locator("#save-status")).toContainText(`tick ${tick} at`);
    await settingsButton(page, "City");
    saved = await page.evaluate(() => window.cityCouncil.downloadCity());
    const id = (await page.evaluate(() => window.cityCouncil.saves.status))?.city.id;
    await page.reload();
    await cityReady(page, 300_000);
    await hideNotes(page);
    const status = await page.evaluate(() => window.cityCouncil.saves.status);
    expect(status?.loadedFrom).toBe("latest save");
    expect(status?.city.id).toBe(id);
    expect(await page.evaluate(() => window.cityCouncil.downloadCity())).toEqual(saved);
    await openTrade(page);
    expect({ goods: await tradeRow(page, "goods"), materials: await tradeRow(page, "materials") }).toEqual(rows);
    await closeTrade(page);
    expect(await page.evaluate((segs) => segs.map((s) => window.cityCouncil.mirror.segmentWays(s, 0).map((w) => w.volume)), industrial)).toEqual(figures);
    // The overlay's average is the page's, not the city's: after a reload it holds today's figure alone.
    await page.keyboard.press("Digit7");
    const way = await page.evaluate((a) => window.cityCouncil.mirror.segmentWays(a?.seg ?? 0, 0).find((w) => w.dir === a?.dir) ?? null, averaged);
    expect(way?.volume).toBe(averaged?.volume);
    // The average is kept in 32-bit floats, so today's figure alone comes back to about a millionth.
    expect(way?.average === null || Math.abs((way?.average ?? 0) - (way?.volume ?? 0)) < 1e-4, `average ${way?.average} after the reload, ${averaged?.average} before, today ${way?.volume}`).toBe(true);
    await look(page, X0 + 2 * SPACING, Z0 + 2 * SPACING, 460, 0.75);
    await shot(page, info, dir, "12-after-reload");
    await page.keyboard.press("Digit7");
  });

  await test.step("13. the command log replays in Node to the page's state hash, and a version 52 save opens and imports its factories' raw materials until plants grow", async () => {
    const { state, tick, log } = await download(page, info, "replay");
    expect(tick).toBe(saved.tick);
    const replayed = holdDemand(FULL_DEMAND, () => replayFrom(townBase(), log, tick));
    const hash = hashState(replayed);
    expect(hash).toBe(hashState(state));
    expect(hash).toBe(saved.hash);
    const fromPage = log.filter((e) => e.playerId !== "fixture").length;
    info.annotations.push({ type: "step 13", description: `seed ${SEED}, ${log.length} commands, ${fromPage} of them the page's, tick ${tick}, hash ${hash}, snapshot version ${SNAPSHOT_VERSION}, protocol ${PROTOCOL_VERSION}` });

    const old = versionFiftyTwoFile();
    expect(deserialize(old).header.stateVersion).toBe(52);
    // The page migrates the save exactly as the sim does, read as it opened, before the clock steps on.
    await openTown(page, info, variant, old, "M5.7 version 52", async () => {
      expect((await page.evaluate(() => window.cityCouncil.downloadCity())).hash).toBe(hashState(deserialize(old).state));
    });
    expect((await page.evaluate(() => window.cityCouncil.saves.status))?.notice ?? "").toContain("Imports now cost money");
    expect(await buildingsOf(page, PLANT_TYPES)).toEqual([]);
    expect((await buildingsOf(page, FACTORY_TYPES)).length).toBeGreaterThan(0);
    await untilLanded(page);
    await look(page, X0 + 2 * SPACING, Z0 + SPACING, 360, 0.75);
    await openTrade(page);
    const before = await tradeRow(page, "materials");
    expect(before.need).toBeGreaterThan(0);
    expect(before.imported).toBe(before.need);
    await shot(page, info, dir, "13-version-52-imports-raw-materials");
    await closeTrade(page);
    for (const col of VERSION_52_FREE_COLS) expect(await heldCommand(page, "ZoneCells", blockZone(col, INDUSTRY_ROW, "industrial"))).toMatchObject({ ok: true });
    for (let day = 0; day < 15 && (await buildingsOf(page, PLANT_TYPES)).length === 0; day++) await advance(page, DAY);
    expect((await buildingsOf(page, PLANT_TYPES)).length, "plants grew").toBeGreaterThan(0);
    await advanceTo(page, (await tickOf(page)) + 6 * DAY);
    await untilLanded(page);
    await openTrade(page);
    const after = await tradeRow(page, "materials");
    expect(after.imported).toBeLessThan(after.need);
    await shot(page, info, dir, "13-version-52-plants-grown");
    await closeTrade(page);
  });
}

/** Chooses `preset` in the settings menu, without a reload, closes the menu, and waits until it is on screen. */
async function choosePreset(page: Page, preset: "low" | "balanced" | "high"): Promise<void> {
  await page.locator("#settings-toggle").click();
  await page.locator("#graphics-preset").selectOption(preset);
  await page.locator("#settings-toggle").click();
  await expect(page.getByRole("region", { name: "Settings", exact: true })).toBeHidden();
  await page.waitForFunction((p) => document.body.dataset["preset"] === p && document.body.dataset["presetSettled"] === "true", preset, { timeout: 600_000 });
}

async function walkthrough(page: Page, info: TestInfo, variant: Variant): Promise<void> {
  const dir = `m5-7-${variant.name}`;
  await tradeTownSteps(page, info, variant, dir);
  await jamSteps(page, info, variant, dir);
  await industrySteps(page, info, variant, dir);
}

// On WebGL 2 and on WebGPU where the browser has an adapter, each a test of its own on a runner of its own
// (scripts/ci-plan.mjs).
test("M5.7 walkthrough on WebGL", async ({ page }, info) => {
  await walkthrough(page, info, WEBGL);
});

test("M5.7 walkthrough on WebGPU", async ({ page }, info) => {
  await walkthrough(page, info, WEBGPU);
});
