import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import {
  CELL_OPEN,
  ZONING_BALANCE,
  cellCorners,
  cellStatuses,
  createState,
  creditMilestones,
  deserialize,
  findRouteBetween,
  fundCity,
  generateTerrain,
  hashState,
  heightAt,
  replayFrom,
  roadTypeIndex,
  routingGraphOf,
  serialize,
  step,
  submit,
  syncCells,
  unlockMilestone,
  type LogEntry,
  type SimState,
} from "../packages/sim/src/index";
import { buildEverySide, finishConstruction } from "./building-fixtures";
import { SEED, groundAt } from "./road-fixtures";
import { frames, openCity } from "./helpers";

// Issue M5.6-13 (#824): the interchange tool. In a city past the highway's
// milestone, with an elevated highway crossing a street, the player turns
// the tool on with Shift I, points at the crossing and sees the diamond the
// generator drafts, clicks to open it as a draft, reads its cost, and builds
// it. Then a half diamond, whose landing handle is dragged clear of the
// houses it would take, and a crossing at too sharp an angle, whose reason
// the cursor carries.
//
// The cities are built in Node with the sim and saved paused, and the page
// holds the worker's clock (`?heldclock`), so the sim steps only when the
// spec says and nothing moves between the draft's price and the charge.

type Vec3 = readonly [number, number, number];
declare const document: { body: { dataset: Record<string, string | undefined> } };
declare const window: {
  cityCouncil: {
    advance(steps: number): Promise<number>;
    mirror: { state: { budget: { treasury: number }; roads: { segType: ArrayLike<number>; segFlags: ArrayLike<number> } } | null };
    camera: Promise<{ rig: { setPose(position: Vec3, target: Vec3): void }; project(x: number, y: number, z: number): { x: number; y: number } }>;
    downloadCity(): Promise<{ hash: string; tick: number }>;
  };
};

test.use({ viewport: { width: 1280, height: 800 } });
test.setTimeout(150_000);

const terrain = generateTerrain(SEED);
/** Screenshots also land here, for the pull request's evidence page. */
const EVIDENCE = process.env["INTERCHANGE_TOOL_EVIDENCE_DIR"];
const RAMP = roadTypeIndex("highwayRamp");
/** Where the highway crosses the street: the generator tests' place, on ground gentle enough for a diamond. */
const [X, Z] = [5500, 1500];

/** A new city past the highway's milestone, funded. */
function base(): SimState {
  const state = createState(SEED);
  creditMilestones(state, unlockMilestone("highways") + 1);
  fundCity(state, 1_000_000_000);
  return state;
}

let seq = 0;
/** Builds `payload` in Node, stepping until it applies, and throws on a refusal. */
function build(state: SimState, payload: unknown): void {
  const result = submit(state, { seq: ++seq, playerId: "fixture", type: "BuildRoad", payload });
  if (!result.ok) throw new Error(`fixture road ${JSON.stringify(payload)} refused: ${result.reason}`);
  do step(state);
  while (state.pending.length > 0);
}

/**
 * An elevated highway east to west through (X, Z), 500 m each way at its
 * level and climbing from the ground 400 m further out, and a street on
 * the ground under it at `degrees` from it.
 */
function crossing(state: SimState, degrees = 90): SimState {
  const at = (x: number, z: number) => ({ x: Math.round(x), z: Math.round(z) });
  build(state, { from: at(X - 900, Z), to: at(X - 500, Z), type: "highway", level: "ground", toLevel: "elevated1" });
  build(state, { from: at(X - 500, Z), to: at(X + 500, Z), type: "highway", level: "elevated1" });
  build(state, { from: at(X + 500, Z), to: at(X + 900, Z), type: "highway", level: "elevated1", toLevel: "ground" });
  const [dx, dz] = [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)];
  build(state, { from: at(X - 900 * dx, Z - 900 * dz), to: at(X + 900 * dx, Z + 900 * dz), type: "street" });
  return state;
}

/** Zones the street's cells whose middles are within 30 m of a line across it at each of `zs`, and puts houses on them. */
function housesAt(state: SimState, zs: readonly number[]): number {
  syncCells(state);
  const depth = ZONING_BALANCE.zoneDepthCells;
  const status = cellStatuses(state);
  const { offset, zone, density } = state.cells;
  for (let segment = 0; segment + 1 < offset.length; segment++) {
    const start = offset[segment] ?? 0;
    const places = ((offset[segment + 1] ?? 0) - start) / (2 * depth);
    for (let place = 0; place < places; place++) {
      for (const side of [0, 1]) {
        for (let d = 0; d < depth; d++) {
          const c = cellCorners(state, { segment, side, place, depth: d });
          if (!c) continue;
          const z = ((c[1] ?? 0) + (c[3] ?? 0) + (c[5] ?? 0) + (c[7] ?? 0)) / 4;
          const i = start + (place * 2 + side) * depth + d;
          if (status[i] !== CELL_OPEN || !zs.some((z0) => Math.abs(z - z0) < 30)) continue;
          zone[i] = 1;
          density[i] = 1;
        }
      }
    }
  }
  const houses = buildEverySide(state).reduce((a, b) => a + b, 0);
  finishConstruction(state);
  return houses;
}

async function look(page: Page, x: number, z: number, height: number, back = 0.6): Promise<void> {
  const g = groundAt(x, z);
  await page.evaluate(async ([p, t]) => (await window.cityCouncil.camera).rig.setPose(p, t), [[x, g + height, z + height * back], [x, g, z]] as const);
  await frames(page, 4);
}

async function screenAt(page: Page, x: number, z: number, raise = 0): Promise<{ x: number; y: number }> {
  const h = Math.max(heightAt(terrain, x, z), terrain.waterLevel) + raise;
  return page.evaluate(async ([x, y, z]) => (await window.cityCouncil.camera).project(x, y, z), [x, h, z] as const);
}

let shotNo = 0;
/** A screenshot for the pull request. */
async function attach(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const file = `${String(++shotNo).padStart(2, "0")}-${name.replace(/[^a-z0-9]+/gi, "-")}.png`;
  const path = testInfo.outputPath(file);
  const png = await page.screenshot();
  writeFileSync(path, png);
  if (EVIDENCE) {
    mkdirSync(EVIDENCE, { recursive: true });
    writeFileSync(`${EVIDENCE}/${file}`, png);
  }
  await testInfo.attach(name, { path, contentType: "image/png" });
}

const treasury = (page: Page) => page.evaluate(() => window.cityCouncil.mirror.state?.budget.treasury ?? NaN);

const rampsBuilt = (page: Page) =>
  page.evaluate((type) => {
    const r = window.cityCouncil.mirror.state?.roads;
    if (!r) return 0;
    let n = 0;
    for (let s = 0; s < r.segFlags.length; s++) if (((r.segFlags[s] ?? 0) & 1) !== 0 && r.segType[s] === type) n++;
    return n;
  }, RAMP);

/** The draft's handles, as the page drew them. */
const handles = (page: Page) => page.evaluate(() => JSON.parse(document.body.dataset["interchangeHandles"] ?? "[]") as { which: "leave" | "land"; x: number; z: number }[]);

/** Turns the tool on with its key, and checks its button says so. */
async function toolOn(page: Page): Promise<void> {
  await page.keyboard.press("Shift+KeyI");
  await expect(page.locator("#interchange-tool")).toHaveAttribute("aria-pressed", "true");
}

/** Points at the crossing, checks the default diamond shows, and clicks to open it as a draft whose price is current. */
async function draftAtCrossing(page: Page): Promise<void> {
  const p = await screenAt(page, X, Z);
  await page.mouse.move(p.x - 30, p.y - 30);
  await page.mouse.move(p.x, p.y, { steps: 4 });
  await frames(page, 3);
  await expect(page.locator("#interchange-readout")).toHaveAttribute("data-kind", "draft");
  await expect(page.locator("#interchange-readout")).toHaveAttribute("data-template", "diamond");
  await page.mouse.click(p.x, p.y);
  const draft = page.locator("#interchange-draft");
  await expect(draft).toHaveAttribute("data-ok", "true");
  await expect(draft).toHaveAttribute("data-current", "true");
}

test("the interchange tool drafts a diamond where a highway crosses a street, prices it and builds it", async ({ page }, testInfo) => {
  const state = crossing(base());
  await openCity(page, serialize(state), { query: "webgl&heldclock", name: "Interchange tool" });
  await look(page, X, Z, 900);
  await toolOn(page);
  await attach(page, testInfo, "the interchange tool on, beside Build and Upgrade");

  await test.step("hovering the crossing shows the diamond, and a click opens it as a draft with its cost", async () => {
    const p = await screenAt(page, X, Z);
    await page.mouse.move(p.x, p.y, { steps: 4 });
    await frames(page, 3);
    await expect(page.locator("#interchange-readout")).toHaveAttribute("data-kind", "draft");
    expect(await page.evaluate(() => document.body.dataset["interchangeHover"])).toBe("draft");
    await attach(page, testInfo, "hovering the crossing: the diamond the generator fits there");
    // Away from the highway the tool shows nothing.
    const away = await screenAt(page, X + 300, Z + 400);
    await page.mouse.move(away.x, away.y, { steps: 4 });
    await frames(page, 3);
    await expect(page.locator("#interchange-readout")).toHaveCount(0);
    await draftAtCrossing(page);
    await expect(page.locator("#interchange-draft")).toHaveAttribute("data-items", "4");
    expect((await handles(page)).map((h) => h.which).sort()).toEqual(["land", "leave"]);
    await frames(page, 3);
    await attach(page, testInfo, "the diamond as a draft, with its handles and its cost in the plan panel");
  });

  await test.step("Build stores the draft as one plan and builds it: the treasury falls by the draft's net cost", async () => {
    const draft = page.locator("#interchange-draft");
    const net = Number(await draft.getAttribute("data-net"));
    expect(net).toBeGreaterThan(0);
    const before = await treasury(page);
    await expect(page.locator("#interchange-build")).toBeEnabled();
    await page.locator("#interchange-build").click();
    // CreatePlan, then BuildPlan: each lands on the next tick the spec lets the worker take.
    await expect
      .poll(async () => {
        await page.evaluate(() => window.cityCouncil.advance(1));
        return rampsBuilt(page);
      })
      .toBeGreaterThanOrEqual(4);
    await expect(page.locator("#interchange-draft")).toHaveCount(0);
    expect(before - (await treasury(page))).toBe(net);
    await page.keyboard.press("Escape");
    await page.mouse.move(10, 10);
    await look(page, X, Z, 700);
    await frames(page, 6);
    await attach(page, testInfo, "the diamond built");
  });

  await test.step("the page's log replays in Node to the page's state hash, and a route from the street onto the highway takes a ramp", async () => {
    const [file] = await Promise.all([page.waitForEvent("download"), page.evaluate(() => window.cityCouncil.downloadCity())]);
    const path = testInfo.outputPath("replay", file.suggestedFilename());
    await file.saveAs(path);
    const { header, state: saved, pagedLog } = deserialize(new Uint8Array(readFileSync(path)));
    const log: LogEntry[] = [...pagedLog, ...saved.log];
    const replayed = replayFrom(base(), log, header.tick);
    expect(hashState(replayed)).toBe(hashState(saved));
    const graph = routingGraphOf(replayed.roads);
    // From the street's south end to the highway's east end: on at the diamond, not through a junction of the two.
    const route = findRouteBetween(graph, X, Z - 880, X + 880, Z);
    if (!route.ok) throw new Error(`no route: ${route.reason}`);
    expect(route.route.segments.some((s) => replayed.roads.segType[s] === RAMP)).toBe(true);
  });
});

test("a half diamond: two ramps dropped, and the landing handle dragged clear of the houses it took", async ({ page }, testInfo) => {
  const state = crossing(base());
  const houses = housesAt(state, [Z - 200, Z + 200]);
  expect(houses).toBeGreaterThan(0);
  await openCity(page, serialize(state), { query: "webgl&heldclock", name: "Half diamond" });
  // From high enough, and south of the crossing, that both landings and 200 m past them clear the panels.
  await look(page, X + 100, Z + 150, 1300, 0.4);
  await toolOn(page);
  await draftAtCrossing(page);
  const draft = page.locator("#interchange-draft");

  await page.locator('#interchange-ramps label[data-ramp="entry1"] input').uncheck();
  await page.locator('#interchange-ramps label[data-ramp="exit2"] input').uncheck();
  await expect(draft).toHaveAttribute("data-items", "2");
  await expect(draft).toHaveAttribute("data-current", "true");
  const taken = Number(await draft.getAttribute("data-taken"));
  expect(taken).toBeGreaterThan(0);
  await frames(page, 3);
  await attach(page, testInfo, `a half diamond, landing among the houses: it takes ${taken}`);

  // The landing handle, on the street 200 m from the crossing, dragged 200 m further along it.
  const land = (await handles(page)).find((h) => h.which === "land");
  if (!land) throw new Error("no landing handle");
  const from = await screenAt(page, land.x, land.z);
  const along = { x: (land.x - X) / 200, z: (land.z - Z) / 200 };
  const to = await screenAt(page, X + along.x * 400, Z + along.z * 400);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 12 });
  await page.mouse.up();
  await expect(page.locator('.interchange-length[data-which="land"]')).toHaveAttribute("data-value", /^(39\d|40\d|41\d)$/);
  await expect(draft).toHaveAttribute("data-current", "true");
  await expect.poll(async () => Number(await draft.getAttribute("data-taken"))).toBeLessThan(taken);
  await frames(page, 3);
  await attach(page, testInfo, `the landing handle dragged 200 m along the street: it takes ${await draft.getAttribute("data-taken")}`);
});

test("at a crossing too sharp for a diamond the cursor carries the generator's reason", async ({ page }, testInfo) => {
  const state = crossing(base(), 40);
  await openCity(page, serialize(state), { query: "webgl&heldclock", name: "Sharp crossing" });
  await look(page, X, Z, 700);
  await toolOn(page);
  const p = await screenAt(page, X, Z);
  await page.mouse.move(p.x - 20, p.y);
  await page.mouse.move(p.x, p.y, { steps: 4 });
  await frames(page, 3);
  const readout = page.locator("#interchange-readout");
  await expect(readout).toHaveAttribute("data-kind", "refused");
  await expect(page.locator("#interchange-reason")).toContainText("less than 60 degrees");
  await attach(page, testInfo, "a crossing at 40 degrees: the reason by the cursor");
  // A click opens no draft, and says why.
  await page.mouse.click(p.x, p.y);
  await expect(page.locator("#interchange-draft")).toHaveCount(0);
});
