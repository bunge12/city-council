// The plan panel's walkthrough as steps (M5-05), on the town of
// plan-panel-city.ts. The M5 close-out's walkthrough (#487) runs them as its steps 1 to 5
// and 15; until #790 plan-panel.spec.ts ran the same five again. Each
// step works through the page's own tools and panel; the page's copy of
// the city is read only to check what the panel says.
//
// The sim is paused for every step that reads a figure twice, so only the
// step's own commands move it (CLAUDE.md). Commands still apply while
// paused. Growth runs with the worker's clock held and stepped a few ticks
// at a time, so how far the town grows before a figure is read does not
// depend on how fast the runner draws (issue #224).

import { mkdirSync, writeFileSync } from "node:fs";
import { expect, type Page, type TestInfo } from "@playwright/test";
import { generateTerrain, heightAt } from "../packages/sim/src/index";
import { BACK, PLAN_ONE, PLAN_TWO, SEED, ZONE_BESIDE, ZONE_UNDER_PLAN_TWO } from "./plan-panel-city";
import { frames, ready } from "./helpers";

type Vec3 = readonly [number, number, number];
interface Preview {
  ok: boolean;
  reason?: string;
  netCost: number;
  construction: { total: number; lines: { kind: string; type: number; level: number; cost: number }[] };
  eminentDomain: { buildings: { id: number; compensation: number }[]; compensation: { total: number } };
  grants: { total: number };
  items: { id: number; reason: string | null }[];
}
declare const window: {
  cityCouncil: {
    sendCommand(type: string, payload: unknown): Promise<{ ok: boolean; reason?: string }>;
    saveNow(): Promise<unknown>;
    holdClock(): Promise<number>;
    advance(steps: number): Promise<number>;
    releaseClock(): Promise<number>;
    mirror: {
      playerId: string;
      state: {
        tick: number;
        speed: number;
        budget: { treasury: number };
        buildings: { flags: Uint8Array };
        log: { seq: number; type: string; playerId: string; payload: unknown }[];
        logSpent: Float64Array;
        plans: { itemPlan: Int32Array };
        roads: { segFlags: Uint8Array; segA: Int32Array; segB: Int32Array; nodeX: Float64Array; nodeZ: Float64Array };
      } | null;
      planPreview(plan: number, items?: number[]): { preview: Preview; current: boolean } | null;
      reservedSlots(): number[];
      buildingsOnSlots(slots: ArrayLike<number>): Int32Array | null;
    };
    view: Promise<{ buildingTop(id: number): { x: number; y: number; z: number } | null }>;
    camera: Promise<{
      rig: { setPose(position: Vec3, target: Vec3): void };
      project(x: number, y: number, z: number): { x: number; y: number };
    }>;
  };
};
declare const document: { body: { dataset: Record<string, string | undefined> } };

const terrain = generateTerrain(SEED);
/** Screenshots also land here, for the pull request's evidence page, or where the M5 walkthrough keeps its own (`keepShotsIn`). */
let evidence = process.env["PLAN_PANEL_EVIDENCE_DIR"];

/** Keeps the steps' screenshots in `dir` too, as the M5 walkthrough does with its own (#487). */
export function keepShotsIn(dir: string): void {
  evidence = dir;
}

// ---- The page ----

const groundAt = (x: number, z: number) => Math.max(heightAt(terrain, x, z), terrain.waterLevel);

/** Looks at (x, z) from `height` up, from the south, and waits for the buildings to settle. */
export async function look(page: Page, x: number, z: number, height: number): Promise<void> {
  const g = groundAt(x, z);
  await page.evaluate(async ([p, t]) => (await window.cityCouncil.camera).rig.setPose(p, t), [[x, g + height, z + height * 0.75], [x, g, z]] as const);
  await page.waitForFunction(() => document.body.dataset["buildingsPending"] === "0" && document.body.dataset["buildingsSettled"] === "true", null, { timeout: 60_000 });
  await frames(page, 4);
}

/** The whole town in view, with the panel on the left clear of it. */
export const townView = (page: Page) => look(page, 4380, 4690, 620);

async function screenAt(page: Page, x: number, z: number, y?: number): Promise<{ x: number; y: number }> {
  return page.evaluate(async ([x, y, z]) => (await window.cityCouncil.camera).project(x, y, z), [x, y ?? groundAt(x, z), z] as const);
}

async function clickAt(page: Page, x: number, z: number): Promise<void> {
  const p = await screenAt(page, x, z);
  await page.mouse.move(p.x, p.y, { steps: 4 });
  await frames(page, 2);
  await page.mouse.click(p.x, p.y);
  await frames(page, 2);
}

/** Moves the pointer off the map, over the top bar. */
export async function away(page: Page): Promise<void> {
  await page.mouse.move(900, 20);
  await frames(page, 4);
}

let shotNo = 0;
/** A screenshot, attached to the test and kept for the evidence page. */
export async function attach(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const file = `${String(++shotNo).padStart(2, "0")}-${name.replace(/[^a-z0-9]+/gi, "-")}.png`;
  const path = testInfo.outputPath(file);
  const png = await page.screenshot();
  writeFileSync(path, png);
  if (evidence) {
    mkdirSync(evidence, { recursive: true });
    writeFileSync(`${evidence}/${file}`, png);
  }
  await testInfo.attach(name, { path, contentType: "image/png" });
}

// ---- The city ----

export const treasury = (page: Page) => page.evaluate(() => window.cityCouncil.mirror.state?.budget.treasury ?? NaN);
const tick = (page: Page) => page.evaluate(() => window.cityCouncil.mirror.state?.tick ?? -1);

/** The sim's preview of plan `plan`, or of the items `items` of it, once the copy has a current one. */
export async function previewOf(page: Page, plan: number, items?: number[]): Promise<Preview> {
  let shown: Preview | null = null;
  await expect
    .poll(async () => {
      const p = await page.evaluate(([plan, items]) => window.cityCouncil.mirror.planPreview(plan, items ?? undefined), [plan, items ?? null] as const);
      shown = p?.current ? p.preview : null;
      return shown !== null;
    })
    .toBe(true);
  if (!shown) throw new Error("no preview");
  return shown;
}

/** Sets the speed with a command, and checks it applied. */
async function speed(page: Page, value: 0 | 4): Promise<void> {
  expect(await page.evaluate((v) => window.cityCouncil.sendCommand("SetSpeed", { speed: v }), value)).toEqual({ ok: true });
  await expect.poll(() => page.evaluate(() => window.cityCouncil.mirror.state?.speed)).toBe(value);
}

/**
 * Runs the game at 4x until `done` holds, at most `maxTicks` ticks, then
 * pauses. The worker's clock is held meanwhile and stepped `chunk` ticks at
 * a time (issue #224).
 */
async function growUntil(page: Page, what: string, done: () => Promise<boolean>, maxTicks: number, chunk = 10): Promise<void> {
  await page.evaluate(() => window.cityCouncil.holdClock());
  await page.evaluate(() => void window.cityCouncil.sendCommand("SetSpeed", { speed: 4 }));
  await page.evaluate(() => window.cityCouncil.advance(1));
  let ran = 0;
  while (!(await done())) {
    if (ran >= maxTicks) throw new Error(`${what}: not there after ${ran} ticks at 4x`);
    await page.evaluate((n) => window.cityCouncil.advance(n), chunk);
    ran += chunk;
  }
  await page.evaluate(() => void window.cityCouncil.sendCommand("SetSpeed", { speed: 0 }));
  await page.evaluate(() => window.cityCouncil.advance(1));
  await page.evaluate(() => window.cityCouncil.releaseClock());
  await expect.poll(() => page.evaluate(() => window.cityCouncil.mirror.state?.speed)).toBe(0);
}

// ---- The panel ----

/** A figure of the cost table, whole dollars, for the plan drawn into (`plan`), the items picked (`selected`) or the plan compared (`compare`). */
export async function line(page: Page, id: string, column: "plan" | "selected" | "compare" = "plan"): Promise<number> {
  const cell = page.locator(`#plan-costs tr[data-line="${id}"] td[data-column="${column}"]`);
  await expect(cell).toHaveAttribute("data-amount", /^-?\d+$/);
  return Number(await cell.getAttribute("data-amount"));
}

/** Waits until the panel's figures for `column` are current, the sim's answer for the city as it is now. */
async function panelCurrent(page: Page, column: "plan" | "selected" | "compare" = "plan"): Promise<void> {
  await expect(page.locator(`#plan-costs thead th[data-column="${column}"]`)).toHaveAttribute("data-current", "true");
}

/** The row of the plans list naming plan `id`. */
const row = (page: Page, id: number) => page.locator(`#plan-list li[data-plan="${id}"]`);

/** Draws a straight avenue from `from` to `to` with the road tool. */
async function avenue(page: Page, from: readonly number[], to: readonly number[]): Promise<void> {
  await page.keyboard.press("KeyR");
  await page.keyboard.press("KeyX");
  await page.keyboard.press("KeyT");
  await clickAt(page, from[0] ?? 0, from[1] ?? 0);
  await clickAt(page, to[0] ?? 0, to[1] ?? 0);
}

const itemCount = (page: Page, plan: number) => page.evaluate((p) => Array.from(window.cityCouncil.mirror.state?.plans.itemPlan ?? []).filter((x) => x === p).length, plan);

/** Hovers building `id` with no tool on, and returns what its readout says about the plan that takes it. */
async function hoverBuilding(page: Page, id: number): Promise<string | null> {
  // A building that grew on the last tick is drawn a frame or more after the copy has it.
  await expect.poll(() => page.evaluate(async (b) => (await window.cityCouncil.view).buildingTop(b) !== null, id), { message: `building ${id} is not drawn` }).toBe(true);
  const top = await page.evaluate(async (b) => (await window.cityCouncil.view).buildingTop(b), id);
  if (!top) throw new Error(`building ${id} is not drawn`);
  const p = await screenAt(page, top.x, top.z, top.y - 1);
  await page.mouse.move(p.x, p.y, { steps: 4 });
  await expect(page.locator("#building-readout")).toHaveAttribute("data-building", String(id));
  const take = page.locator("#building-plan");
  return (await take.count()) > 0 ? take.getAttribute("data-compensation") : null;
}

// ---- The steps ----

/** What the steps learn as they go, for the steps after. */
export interface PlanWalk {
  /** The first plan and the second, by id. */
  one: number;
  two: number;
  /** The first plan's eminent domain before the town grew. */
  eminentBefore: number;
}

/**
 * Step 1 and 2: with the Plan switch on, the road and upgrade tools draw the
 * first plan through the town. The panel opens with the switch, prices the
 * plan, and its net cost is construction plus eminent domain less grants.
 * The houses in the way are highlighted, and hovering one gives its
 * compensation.
 */
export async function drawFirstPlan(page: Page, testInfo: TestInfo): Promise<PlanWalk> {
  await speed(page, 0);
  await townView(page);
  const before = await treasury(page);
  await page.keyboard.press("KeyF");
  await expect(page.locator("#plan-panel")).toBeVisible();
  await expect(page.locator("#plan-panel")).toContainText("No plans yet");
  await avenue(page, PLAN_ONE.throughHouses.from, PLAN_ONE.throughHouses.to);
  await expect(page.locator("#plan-list li")).toHaveCount(1);
  const one = Number(await page.locator("#plan-list li").first().getAttribute("data-plan"));
  await expect.poll(() => itemCount(page, one)).toBe(1);
  await avenue(page, PLAN_ONE.throughEmpty.from, PLAN_ONE.throughEmpty.to);
  await expect.poll(() => itemCount(page, one)).toBe(2);
  await page.keyboard.press("KeyV");
  await page.keyboard.press("KeyX");
  await clickAt(page, PLAN_ONE.upgrade[0], PLAN_ONE.upgrade[1]);
  await expect.poll(() => itemCount(page, one)).toBe(3);
  await avenue(page, PLAN_ONE.openGround.from, PLAN_ONE.openGround.to);
  await expect.poll(() => itemCount(page, one)).toBe(4);
  // Back to no tool, so the pointer reads buildings.
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect.poll(() => page.evaluate(() => document.body.dataset["planDrawn"])).toBe("road:3,upgrade:1,removeRoad:0,removeBuilding:0");
  // Drawing is free.
  expect(await treasury(page)).toBe(before);

  await panelCurrent(page);
  const p = await previewOf(page, one);
  const construction = await line(page, "construction");
  const eminent = await line(page, "eminentDomain");
  const grants = await line(page, "grants");
  const net = await line(page, "net");
  expect(construction).toBe(p.construction.total);
  expect(eminent).toBe(p.eminentDomain.compensation.total);
  expect(grants).toBe(p.grants.total);
  expect(net).toBe(construction + eminent - grants);
  expect(net).toBe(p.netCost);
  expect(eminent).toBeGreaterThan(0);
  // Upgrade and road lines, by type, and what the city has to pay with.
  await expect(page.locator("#plan-costs tr[data-line^='construction:road:']")).toHaveCount(1);
  await expect(page.locator("#plan-costs tr[data-line^='construction:upgrade:']")).toHaveCount(1);
  expect(await line(page, "treasury")).toBe(before);
  expect(await line(page, "credit")).toBeGreaterThan(0);
  expect(await line(page, "upkeep")).toBeGreaterThan(0);
  await expect(page.locator(`#plan-costs tr[data-line="net"] td.warn`)).toHaveCount(0);
  await expect(row(page, one)).toHaveAttribute("data-net", String(net));
  // The houses in the way are highlighted, each with its compensation on hover.
  const taken = p.eminentDomain.buildings.map((b) => b.id);
  expect(taken.length).toBeGreaterThan(0);
  await expect.poll(() => page.evaluate(() => document.body.dataset["planTakes"])).toBe(taken.join(","));
  const first = p.eminentDomain.buildings[0];
  if (!first) throw new Error("no building in the way");
  expect(await hoverBuilding(page, first.id)).toBe(String(first.compensation));
  await expect(page.locator("#building-plan")).toContainText("Plan 1 takes it");
  await attach(page, testInfo, "the cost panel, with the houses in the way highlighted");
  await away(page);
  return { one, two: -1, eminentBefore: eminent };
}

/**
 * Step 2 again, once the first plan also holds a curve raised at its end and
 * a road marked for removal (M5 review, #652): every construction line is
 * the sim's, by kind, road type and level, there are lines at two levels and
 * one for the removal, and the net cost is construction plus eminent domain
 * less grants.
 */
export async function pricedInFull(page: Page, walk: PlanWalk): Promise<void> {
  await panelCurrent(page);
  const p = await previewOf(page, walk.one);
  const construction = await line(page, "construction");
  const eminent = await line(page, "eminentDomain");
  const grants = await line(page, "grants");
  expect(construction).toBe(p.construction.total);
  expect(eminent).toBe(p.eminentDomain.compensation.total);
  expect(grants).toBe(p.grants.total);
  expect(await line(page, "net")).toBe(construction + eminent - grants);
  expect(p.netCost).toBe(construction + eminent - grants);
  for (const l of p.construction.lines) expect(await line(page, `construction:${l.kind}:${l.type}:${l.level}`)).toBe(l.cost);
  await expect(page.locator("#plan-costs tr[data-line^='construction:']")).toHaveCount(p.construction.lines.length);
  expect(p.construction.lines.map((l) => l.kind)).toContain("removeRoad");
  expect(new Set(p.construction.lines.filter((l) => l.kind === "road").map((l) => l.level)).size).toBeGreaterThan(1);
}

/**
 * Step 3: the town grows for a game day or so, and a house that goes up in
 * the plan's path is highlighted and raises the eminent domain line. Then
 * the back street the plan upgrades is bulldozed, and the upgrade is
 * flagged with the reason and drops out of the totals.
 */
export async function townGrowsAndChanges(page: Page, testInfo: TestInfo, walk: PlanWalk): Promise<void> {
  const takenBefore = (await previewOf(page, walk.one)).eminentDomain.buildings.map((b) => b.id);
  await growUntil(
    page,
    "a house in the plan's path",
    // A new building in the way: people moving into the houses already there raise their compensation too.
    // Read from the answer for the held tick, waited for, so how fast the page asks does not decide where growth stops.
    async () => (await previewOf(page, walk.one)).eminentDomain.buildings.some((b) => !takenBefore.includes(b.id)),
    1500,
  );
  await panelCurrent(page);
  const grown = await previewOf(page, walk.one);
  expect(await line(page, "eminentDomain")).toBe(grown.eminentDomain.compensation.total);
  expect(grown.eminentDomain.compensation.total).toBeGreaterThan(walk.eminentBefore);
  const newcomers = grown.eminentDomain.buildings.filter((b) => !takenBefore.includes(b.id));
  expect(newcomers.length).toBeGreaterThan(0);
  await expect.poll(() => page.evaluate(() => document.body.dataset["planTakes"])).toBe(grown.eminentDomain.buildings.map((b) => b.id).join(","));
  const newcomer = newcomers[0];
  if (!newcomer) throw new Error("no newcomer");
  expect(await hoverBuilding(page, newcomer.id)).toBe(String(newcomer.compensation));
  await attach(page, testInfo, "a house grown in the plan's path, highlighted, and eminent domain risen");
  await away(page);

  // The back street, bulldozed with the Plan switch off.
  const upgradeLine = page.locator("#plan-costs tr[data-line^='construction:upgrade:']");
  await expect(upgradeLine).toHaveCount(1);
  await page.keyboard.press("KeyF");
  await expect(page.locator("#plan-panel")).toHaveCount(0);
  await page.keyboard.press("KeyB");
  await clickAt(page, BACK.x0 + 60, BACK.z);
  await expect.poll(() => page.evaluate(() => (window.cityCouncil.mirror.state?.log ?? []).at(-1)?.type)).toBe("BulldozeRoad");
  await page.keyboard.press("Escape");
  await page.keyboard.press("KeyF");
  await panelCurrent(page);
  const flagged = page.locator("#plan-flagged li[data-kind='upgrade']");
  await expect(flagged).toHaveCount(1);
  await expect(flagged).toContainText("removed or changed since it was planned");
  // It adds nothing: no upgrade line, and the net cost is the rest.
  await expect(upgradeLine).toHaveCount(0);
  const after = await previewOf(page, walk.one);
  expect(await line(page, "net")).toBe(after.netCost);
  expect(after.netCost).toBe(after.construction.total + after.eminentDomain.compensation.total - after.grants.total);
  // A plan with a flagged item is refused whole, and the panel says why.
  await expect(page.locator("#plan-build-all")).toBeDisabled();
  await expect(page.locator("#plan-all-why")).toContainText("cannot be built");
  await attach(page, testInfo, "the upgrade flagged once its street was bulldozed");
}

/**
 * Step 4: a second plan for the same avenue on another route, both named,
 * compared side by side, one hidden and shown again, and the second's
 * corridor reserved. Ground zoned under it grows nothing over the next game
 * days while ground beside it fills, and its cells show hatched.
 */
export async function secondPlanReserved(page: Page, testInfo: TestInfo, walk: PlanWalk): Promise<void> {
  await page.locator("#plan-new").click();
  await avenue(page, PLAN_TWO.from, PLAN_TWO.to);
  await expect(page.locator("#plan-list li")).toHaveCount(2);
  const two = Number(await page.locator("#plan-list li").nth(1).getAttribute("data-plan"));
  walk.two = two;
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");

  // Both named.
  for (const [id, name] of [
    [walk.one, "Avenue north"],
    [two, "Avenue south"],
  ] as const) {
    await row(page, id).locator(".plan-rename").click();
    const field = row(page, id).locator(".plan-name-input");
    await field.fill(name);
    await field.press("Enter");
    await expect(row(page, id)).toHaveAttribute("data-name", name);
  }

  // Compared: the first drawn into, the second beside it.
  await row(page, walk.one).locator(".plan-name").click();
  await row(page, two).locator(".plan-compare").click();
  await panelCurrent(page, "compare");
  const second = await previewOf(page, two);
  expect(await line(page, "net", "compare")).toBe(second.netCost);
  expect(await line(page, "net", "plan")).toBe((await previewOf(page, walk.one)).netCost);
  await expect(row(page, two)).toHaveAttribute("data-net", String(second.netCost));
  await expect(page.locator("#plan-costs thead th[data-column='compare']")).toHaveText("Avenue south");

  // Hidden and shown again.
  const shownBoth = await page.evaluate(() => document.body.dataset["planDrawn"]);
  await row(page, two).locator(".plan-show").click();
  await expect(row(page, two).locator(".plan-show")).toHaveAttribute("aria-pressed", "false");
  await expect.poll(() => page.evaluate(() => document.body.dataset["planDrawn"])).not.toBe(shownBoth);
  await row(page, two).locator(".plan-show").click();
  await expect.poll(() => page.evaluate(() => document.body.dataset["planDrawn"])).toBe(shownBoth);
  await away(page);
  await attach(page, testInfo, "two plans, named and compared side by side");

  // The second's corridor reserved, then the ground under it and beside it zoned.
  await row(page, two).locator(".plan-reserve").click();
  await expect(row(page, two)).toHaveAttribute("data-reserved", "true");
  expect(await page.evaluate((rects) => window.cityCouncil.sendCommand("ZoneCells", { zone: "residential", density: 1, rects }), [ZONE_UNDER_PLAN_TWO, ZONE_BESIDE])).toEqual({ ok: true });
  const reserved = await page.evaluate(() => window.cityCouncil.mirror.reservedSlots());
  expect(reserved.length).toBeGreaterThan(20);
  const onReserved = () => page.evaluate((slots) => Array.from(window.cityCouncil.mirror.buildingsOnSlots(slots) ?? []).filter((b) => b >= 0).length, reserved);
  const buildings = () => page.evaluate(() => Array.from(window.cityCouncil.mirror.state?.buildings.flags ?? []).filter((f) => (f & 1) !== 0).length);
  const startedWith = await buildings();
  const startTick = await tick(page);
  // A few game days, and at least until the ground beside has filled with a few houses.
  await growUntil(page, "houses beside the corridor", async () => (await buildings()) >= startedWith + 4 && (await tick(page)) >= startTick + 300, 1500, 25);
  expect(await onReserved()).toBe(0);
  expect(await buildings()).toBeGreaterThanOrEqual(startedWith + 4);

  // The reserved cells hatched in the zoning overlay, which the zone tool brings.
  await page.keyboard.press("KeyK");
  await expect.poll(() => page.evaluate(() => Number(document.body.dataset["cellsReserved"] ?? "0"))).toBeGreaterThan(0);
  await look(page, 4500, 4640, 260);
  await attach(page, testInfo, "the second plan's reserved corridor, hatched, with nothing grown on it");
  await page.keyboard.press("KeyK");
  await townView(page);
}

/**
 * Step 5: the open-ground avenue of the first plan picked on the map and
 * built. The treasury drops by exactly the selection's net cost, in one log
 * entry, and the rest stays a plan. Undo takes the roads back, refunds the
 * construction and puts the item back. A selection that takes buildings
 * says before the click that it cannot be undone.
 */
export async function buildSelection(page: Page, testInfo: TestInfo, walk: PlanWalk): Promise<void> {
  await row(page, walk.one).locator(".plan-name").click();
  await page.locator("#plan-select").click();
  await expect(page.locator("#plan-select")).toHaveAttribute("aria-pressed", "true");
  // The item through the houses: it takes buildings, so the panel says before the click that its build is for good.
  await clickAt(page, PLAN_ONE.throughHouses.from[0], (PLAN_ONE.throughHouses.from[1] + PLAN_ONE.throughHouses.to[1]) / 2);
  await expect(page.locator("#plan-panel")).not.toHaveAttribute("data-selected", "");
  await panelCurrent(page, "selected");
  await expect(page.locator("#plan-selected-no-undo")).toContainText("cannot be undone");
  // Taken out of the plan, and put back with undo: taking items out is free, and undone like any plan command.
  const all = await itemCount(page, walk.one);
  const before = await treasury(page);
  await page.locator("#plan-remove-selected").click();
  await expect.poll(() => itemCount(page, walk.one)).toBe(all - 1);
  await expect(page.locator("#plan-panel")).toHaveAttribute("data-selected", "");
  await page.keyboard.press("Control+KeyZ");
  await expect.poll(() => itemCount(page, walk.one)).toBe(all);
  expect(await treasury(page)).toBe(before);
  await clickAt(page, PLAN_ONE.throughHouses.from[0], (PLAN_ONE.throughHouses.from[1] + PLAN_ONE.throughHouses.to[1]) / 2);
  await expect(page.locator("#plan-panel")).not.toHaveAttribute("data-selected", "");
  await page.locator("#plan-clear-selection").click();
  await expect(page.locator("#plan-panel")).toHaveAttribute("data-selected", "");

  // The open-ground avenue, picked with a drag along it.
  const a = await screenAt(page, PLAN_ONE.openGround.from[0] + 20, PLAN_ONE.openGround.from[1]);
  const b = await screenAt(page, PLAN_ONE.openGround.to[0] - 20, PLAN_ONE.openGround.to[1]);
  await page.mouse.move(a.x, a.y, { steps: 4 });
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 20 });
  await page.mouse.up();
  await frames(page, 2);
  const picked = (await page.locator("#plan-panel").getAttribute("data-selected")) ?? "";
  expect(picked).not.toBe("");
  const items = picked.split(",").map(Number);
  expect(items).toHaveLength(1);
  await panelCurrent(page, "selected");
  const part = await previewOf(page, walk.one, items);
  expect(part.eminentDomain.buildings).toEqual([]);
  expect(await line(page, "net", "selected")).toBe(part.netCost);
  await expect(page.locator("#plan-selected-no-undo")).toHaveCount(0);
  await expect(page.locator("#plan-build-selected")).toBeEnabled();
  await away(page);
  await attach(page, testInfo, "the open-ground avenue picked, priced beside the whole plan");

  const treasuryBefore = await treasury(page);
  const logBefore = await page.evaluate(() => window.cityCouncil.mirror.state?.log.length ?? 0);
  const itemsBefore = await itemCount(page, walk.one);
  const roadsBefore = await liveSegments(page);
  await page.locator("#plan-build-selected").click();
  await expect.poll(() => itemCount(page, walk.one)).toBe(itemsBefore - 1);
  // The avenue stands: at least one segment more, its middle on a road (M5 review, #652).
  expect(await liveSegments(page)).toBeGreaterThan(roadsBefore);
  expect(await roadAt(page, OPEN_MIDDLE)).toBe(true);
  expect(await treasury(page)).toBe(treasuryBefore - part.netCost);
  const entries = await page.evaluate((n) => (window.cityCouncil.mirror.state?.log ?? []).slice(n).map((e) => e.type), logBefore);
  expect(entries).toEqual(["BuildPlan"]);
  await expect(page.locator("#plan-panel")).toHaveAttribute("data-selected", "");
  await attach(page, testInfo, "the picked avenue built, the rest still a plan");

  // Undo: the roads go, the construction is refunded, and the item is back in the plan.
  await page.keyboard.press("Control+KeyZ");
  await expect.poll(() => itemCount(page, walk.one)).toBe(itemsBefore);
  expect(await treasury(page)).toBe(treasuryBefore);
  expect(await liveSegments(page)).toBe(roadsBefore);
  expect(await roadAt(page, OPEN_MIDDLE)).toBe(false);
}

/** The middle of the open-ground avenue of the first plan. */
const OPEN_MIDDLE = { x: (PLAN_ONE.openGround.from[0] + PLAN_ONE.openGround.to[0]) / 2, z: (PLAN_ONE.openGround.from[1] + PLAN_ONE.openGround.to[1]) / 2 };

/** Live road segments in the page's copy of the city. */
const liveSegments = (page: Page) =>
  page.evaluate(() => {
    let n = 0;
    for (const f of window.cityCouncil.mirror.state?.roads.segFlags ?? []) n += f & 1;
    return n;
  });

/** Whether a live segment in the page's copy passes within 2 m of `p`, measured to its chord. */
function roadAt(page: Page, p: { x: number; z: number }): Promise<boolean> {
  return page.evaluate(({ x, z }) => {
    const net = window.cityCouncil.mirror.state?.roads;
    if (!net) return false;
    for (let seg = 0; seg < net.segFlags.length; seg++) {
      if (((net.segFlags[seg] ?? 0) & 1) === 0) continue;
      const a = net.segA[seg] ?? 0;
      const b = net.segB[seg] ?? 0;
      const ax = net.nodeX[a] ?? 0, az = net.nodeZ[a] ?? 0, bx = net.nodeX[b] ?? 0, bz = net.nodeZ[b] ?? 0;
      const dx = bx - ax, dz = bz - az;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
      if (Math.hypot(ax + t * dx - x, az + t * dz - z) < 2) return true;
    }
    return false;
  }, p);
}

/** Step 6: after a reload, the plans and their names come back, and a plan hidden in this browser stays hidden. */
export async function plansAfterReload(page: Page, walk: PlanWalk): Promise<void> {
  await row(page, walk.two).locator(".plan-show").click();
  await expect(row(page, walk.two).locator(".plan-show")).toHaveAttribute("aria-pressed", "false");
  await page.evaluate(() => window.cityCouncil.saveNow());
  await page.reload();
  await ready(page);
  await page.waitForFunction(() => document.body.dataset["saveLoaded"] === "true", null, { timeout: 60_000 });
  await page.keyboard.press("KeyF");
  await expect(row(page, walk.one)).toHaveAttribute("data-name", "Avenue north");
  await expect(row(page, walk.two)).toHaveAttribute("data-name", "Avenue south");
  await expect(row(page, walk.two)).toHaveAttribute("data-reserved", "true");
  await expect(row(page, walk.two).locator(".plan-show")).toHaveAttribute("aria-pressed", "false");
  await expect(row(page, walk.one).locator(".plan-show")).toHaveAttribute("aria-pressed", "true");
}
