import { mkdirSync, writeFileSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { BUILDING_TYPES, POPS_BALANCE, cellAt, createState, generateTerrain, heightAt, syncCells, type SimState } from "../packages/sim/src/index";
import { addBuilding } from "../packages/sim/src/buildings/buildings";
import { addPop } from "../packages/sim/src/pops/pops";
import { lotProblem } from "../packages/sim/src/buildings/where";
import { finishConstruction } from "./building-fixtures";
import { SEED, buildRoads, groundAt } from "./road-fixtures";
import { frames, openCity } from "./helpers";

// M5-04: plan mode in the road tools. F turns the Plan switch on, and the
// road, grid, upgrade and bulldoze tools then draw into a plan: each click
// sends AddPlanItems with what it would have built, upgraded or removed,
// and the first makes the plan. Each item is drawn dashed, nothing is built
// and the treasury does not move. Hiding the plan takes it off the map.
//
// The city is built in Node with the sim and imported as a city file: a
// street running east from (4200, 4600) with a house on every two cells of
// its north side, and an empty street along z = 4480 north of them.
// The sim is paused while the plan is drawn, so the treasury cannot move
// for any other reason: plan commands still apply while paused.

type Vec3 = readonly [number, number, number];
declare const window: {
  cityCouncil: {
    sendCommand(type: string, payload: unknown): Promise<{ ok: boolean }>;
    mirror: {
      playerId: string;
      state: {
        budget: { treasury: number };
        buildings: { flags: Uint8Array; firstPlace: Int32Array };
        log: { type: string; playerId: string; payload: unknown }[];
        roads: { segFlags: Uint8Array };
        plans: { itemPlan: Int32Array };
      } | null;
    };
    view: Promise<{ buildingTop(id: number): { x: number; y: number; z: number } | null }>;
    camera: Promise<{
      rig: { setPose(position: Vec3, target: Vec3): void };
      project(x: number, y: number, z: number): { x: number; y: number };
    }>;
  };
};
declare const document: { body: { dataset: Record<string, string | undefined> } };

test.use({ viewport: { width: 1280, height: 800 } });
test.setTimeout(240_000);

const terrain = generateTerrain(SEED);
const CELL = 8;
/** Screenshots also land here, for the pull request's evidence page. */
const EVIDENCE = process.env["PLAN_MODE_EVIDENCE_DIR"];

const cellCentre = (p: number, k: number): [number, number] => [4200 + CELL * p + CELL / 2, 4594 - CELL * k - CELL / 2];

/** The street with houses two cells wide and four deep along its north side, and an empty street behind them. */
function houseCity(): SimState {
  const state = createState(SEED);
  buildRoads(state, [
    [[4200, 4600], [4392, 4600], "street"],
    [[4200, 4480], [4392, 4480], "street"],
  ]);
  syncCells(state);
  for (let p = 0; p < 24; p++) {
    for (let k = 0; k < 6; k++) {
      const [x, z] = cellCentre(p, k);
      const cell = cellAt(state, x, z);
      if (!cell) continue;
      state.cells.zone[cell.index] = 1;
      state.cells.density[cell.index] = 1;
    }
  }
  const type = BUILDING_TYPES.findIndex((t) => t.id === "single-family-home");
  for (let p = 0; p + 1 < 24; p += 2) {
    const [x, z] = cellCentre(p, 0);
    const cell = cellAt(state, x, z);
    if (!cell) continue;
    const shape = { first: { seg: cell.segment, side: cell.side, place: cell.place, dir: 0 }, width: 2, depth: 4, back: null };
    if (lotProblem(state, shape, 1, 1) !== null) continue;
    const lot = { firstSeg: cell.segment, firstSide: cell.side, firstPlace: cell.place, dir: 0, width: 2, depth: 4, backSeg: 0, backSide: 0, backPlace: 0, backDir: 0, backDepth: 0 };
    const home = addBuilding(state, { ...lot, type, residents: 3, variant: p * 7 });
    addPop(state, { home, size: 2, education: 1, wealth: 1, children: 0, satisfaction: 100, graceDays: POPS_BALANCE.newcomer.graceDays });
  }
  finishConstruction(state);
  return state;
}

/** Looks at (x, z) from `height` up, from the south. */
async function look(page: Page, x: number, z: number, height: number): Promise<void> {
  const g = groundAt(x, z);
  await page.evaluate(async ([p, t]) => (await window.cityCouncil.camera).rig.setPose(p, t), [[x, g + height, z + height * 0.75], [x, g, z]] as const);
  await page.waitForFunction(() => document.body.dataset["buildingsPending"] === "0" && document.body.dataset["buildingsSettled"] === "true", null, { timeout: 60_000 });
  await frames(page, 4);
}

async function screenAt(page: Page, x: number, z: number, y?: number): Promise<{ x: number; y: number }> {
  const h = y ?? Math.max(heightAt(terrain, x, z), terrain.waterLevel);
  return page.evaluate(async ([x, y, z]) => (await window.cityCouncil.camera).project(x, y, z), [x, h, z] as const);
}

async function clickAt(page: Page, x: number, z: number): Promise<void> {
  const p = await screenAt(page, x, z);
  await page.mouse.move(p.x, p.y, { steps: 4 });
  await frames(page, 2);
  await page.mouse.click(p.x, p.y);
  await frames(page, 2);
}

async function away(page: Page): Promise<void> {
  await page.mouse.move(640, 20);
  await frames(page, 4);
}

/** What the plan layer draws, by kind, as `road:1,upgrade:0,...`. */
const drawn = (page: Page) => page.evaluate(() => document.body.dataset["planDrawn"] ?? "");
const dashes = (page: Page) => page.evaluate(() => Number(document.body.dataset["planDashes"] ?? "0"));
const treasury = (page: Page) => page.evaluate(() => window.cityCouncil.mirror.state?.budget.treasury ?? NaN);

/** Each plan command in the log, with the player who sent it. */
async function planLog(page: Page): Promise<{ type: string; player: string; items: string[] }[]> {
  return page.evaluate(() =>
    (window.cityCouncil.mirror.state?.log ?? [])
      .filter((e) => e.type === "CreatePlan" || e.type === "AddPlanItems")
      .map((e) => ({ type: e.type, player: e.playerId, items: ((e.payload as { items?: { kind: string }[] }).items ?? []).map((i) => i.kind) })),
  );
}

let shotNo = 0;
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

test("plan mode: every road tool draws into a plan, dashed, for nothing, and a hidden plan is not drawn", async ({ page }, testInfo) => {
  await openCity(page, houseCity(), { name: "Plan town" });
  // Paused, so nothing but a plan command could move the treasury. Commands still apply.
  expect(await page.evaluate(() => window.cityCouncil.sendCommand("SetSpeed", { speed: 0 }))).toEqual({ ok: true });
  await expect(page.locator("#sim-speed")).toHaveText("paused");
  // Centred a little west of the drawing, so its first click clears the plan panel under the views (#669), and south, so its lowest click clears the road tray (#819).
  await look(page, 4390, 4600, 560);
  const before = await treasury(page);
  const player = await page.evaluate(() => window.cityCouncil.mirror.playerId);
  const roadsBefore = await page.evaluate(() => Array.from(window.cityCouncil.mirror.state?.roads.segFlags ?? []).filter((f) => (f & 1) !== 0).length);

  await test.step("F turns the Plan switch on, and the menu says the first click makes a plan", async () => {
    await page.keyboard.press("KeyF");
    await expect(page.locator("#plan-switch")).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("#plan-target-name")).toHaveText(/new plan/);
  });

  await test.step("a straight avenue", async () => {
    await page.keyboard.press("KeyR");
    await page.keyboard.press("KeyX");
    await page.keyboard.press("KeyT");
    await clickAt(page, 4200, 4420);
    await clickAt(page, 4392, 4420);
    await expect.poll(() => drawn(page)).toBe("road:1,upgrade:0,removeRoad:0,removeBuilding:0");
    await expect(page.locator("#plan-target-name")).toHaveText("Plan 1 · 1 item");
  });

  await test.step("a curve from the end of the house street", async () => {
    await page.keyboard.press("KeyZ");
    await page.keyboard.press("KeyY");
    await clickAt(page, 4392, 4600);
    await clickAt(page, 4470, 4600);
    await clickAt(page, 4500, 4680);
    await expect.poll(() => drawn(page)).toBe("road:2,upgrade:0,removeRoad:0,removeBuilding:0");
  });

  await test.step("a grid", async () => {
    await page.keyboard.press("KeyG");
    // Two blocks deep, so it has a street inside it as well as round it.
    const a = await screenAt(page, 4460, 4340);
    const b = await screenAt(page, 4720, 4340);
    const c = await screenAt(page, 4720, 4580);
    await page.mouse.move(a.x, a.y, { steps: 4 });
    await frames(page);
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: 30 });
    await frames(page);
    await page.mouse.up();
    await frames(page);
    await page.mouse.move(c.x, c.y, { steps: 20 });
    await frames(page);
    await page.mouse.click(c.x, c.y);
    await frames(page);
    await expect.poll(() => page.evaluate(() => document.body.dataset["gridPreview"])).toBe("ok");
    await page.keyboard.press("Enter");
    await expect.poll(async () => Number(/road:(\d+)/.exec(await drawn(page))?.[1] ?? 0)).toBeGreaterThan(4);
  });

  await test.step("an upgrade of the empty street to an avenue", async () => {
    await page.keyboard.press("KeyV");
    await page.keyboard.press("KeyX");
    await clickAt(page, 4240, 4480);
    await expect.poll(async () => /upgrade:(\d+)/.exec(await drawn(page))?.[1]).toBe("1");
  });

  await test.step("a stretch of road and a house marked for removal", async () => {
    await page.keyboard.press("KeyB");
    await clickAt(page, 4350, 4480);
    await expect.poll(async () => /removeRoad:(\d+)/.exec(await drawn(page))?.[1]).toBe("1");
    const houses = await page.evaluate(() => {
      const b = window.cityCouncil.mirror.state?.buildings;
      return b ? Array.from(b.flags.keys()).filter((id) => ((b.flags[id] ?? 0) & 1) !== 0) : [];
    });
    // One east of the middle, clear of the plan panel along the left edge (M5-05).
    const house = houses[8] ?? -1;
    const top = await page.evaluate(async (id) => (await window.cityCouncil.view).buildingTop(id), house);
    if (!top) throw new Error(`house ${house} is not drawn`);
    const p = await screenAt(page, top.x, top.z, top.y - 1);
    await page.mouse.move(p.x, p.y, { steps: 4 });
    await frames(page, 3);
    await expect.poll(() => page.evaluate(() => document.body.dataset["bulldozeTarget"])).toBe(`building:${house}`);
    await page.mouse.click(p.x, p.y);
    await expect.poll(async () => /removeBuilding:(\d+)/.exec(await drawn(page))?.[1]).toBe("1");
    // Marked, not removed: the house still stands.
    expect(await page.evaluate((id) => ((window.cityCouncil.mirror.state?.buildings.flags[id] ?? 0) & 1) !== 0, house)).toBe(true);
    await page.keyboard.press("KeyB");
  });

  await test.step("everything is drawn dashed, nothing was built, the treasury did not move, and the log names the player each time", async () => {
    await away(page);
    expect(await dashes(page)).toBeGreaterThan(20);
    expect(await treasury(page)).toBe(before);
    expect(await page.evaluate(() => Array.from(window.cityCouncil.mirror.state?.roads.segFlags ?? []).filter((f) => (f & 1) !== 0).length)).toBe(roadsBefore);
    const log = await planLog(page);
    expect(log.map((e) => e.type)).toEqual(["CreatePlan", "AddPlanItems", "AddPlanItems", "AddPlanItems", "AddPlanItems", "AddPlanItems", "AddPlanItems"]);
    expect(log.map((e) => e.items[0])).toEqual([undefined, "road", "road", "road", "upgrade", "removeRoad", "removeBuilding"]);
    for (const e of log) expect(e.player).toBe(player);
    await page.keyboard.press("KeyL");
    const rows = page.locator("#activity-log tbody tr", { hasText: "AddPlanItems" });
    await expect(rows).toHaveCount(6);
    for (let i = 0; i < 6; i++) await expect(rows.nth(i).locator("td").nth(1)).toHaveText(player);
    await page.keyboard.press("KeyL");
    await away(page);
    await attach(page, testInfo, "a plan with every kind of item");
    await look(page, 4320, 4500, 260);
    await expect.poll(() => page.evaluate(() => document.body.dataset["zoomBand"])).toBe("street");
    await attach(page, testInfo, "the upgrade, the removals and the avenue at street zoom");
    await look(page, 4450, 4520, 1500);
    await expect.poll(() => page.evaluate(() => document.body.dataset["zoomBand"])).toBe("district");
    await attach(page, testInfo, "the whole plan at district zoom");
    await look(page, 4390, 4600, 560);
  });

  await test.step("hiding the plan takes all of it off the map, and showing it brings it back", async () => {
    const shown = await drawn(page);
    const shownDashes = await dashes(page);
    await page.locator("#plan-shown").click();
    await expect(page.locator("#plan-shown")).toHaveAttribute("aria-pressed", "false");
    await expect.poll(() => drawn(page)).toBe("road:0,upgrade:0,removeRoad:0,removeBuilding:0");
    await expect.poll(() => dashes(page)).toBe(0);
    await away(page);
    await attach(page, testInfo, "the plan hidden");
    await page.locator("#plan-shown").click();
    await expect.poll(() => drawn(page)).toBe(shown);
    await expect.poll(() => dashes(page)).toBe(shownDashes);
  });

  await test.step("undo with the switch on takes back the last plan command", async () => {
    await page.keyboard.press("Control+KeyZ");
    await expect.poll(async () => /removeBuilding:(\d+)/.exec(await drawn(page))?.[1]).toBe("0");
    expect(await treasury(page)).toBe(before);
  });
});

// #513: the readout over a planned item names its plan and who drew it, and
// gives its state from previewPlan: its cost, or why it cannot be built.
// The sim stays paused, so no game time passes between what the steps read.
test.describe("the readout over a planned item", () => {
  // The evidence page's screenshots are taken at twice the pixels.
  test.use({ deviceScaleFactor: EVIDENCE ? 2 : 1 });

  /** The readout with room round it, for a screenshot of it over the map. */
  async function shoot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
    const box = await page.locator("#plan-item-readout").boundingBox();
    if (!box) throw new Error("no readout to shoot");
    const x = Math.max(0, Math.round(box.x - 280));
    const y = Math.max(0, Math.round(box.y - 220));
    const clip = { x, y, width: Math.min(1280 - x, Math.round(box.width + 560)), height: Math.min(800 - y, Math.round(box.height + 440)) };
    const file = `readout-${name.replace(/[^a-z0-9]+/gi, "-")}.png`;
    const path = testInfo.outputPath(file);
    const png = await page.screenshot({ clip });
    writeFileSync(path, png);
    if (EVIDENCE) {
      mkdirSync(EVIDENCE, { recursive: true });
      writeFileSync(`${EVIDENCE}/${file}`, png);
    }
    await testInfo.attach(name, { path, contentType: "image/png" });
  }

  /** Hovers ground point (x, z), and waits for the readout over item `item` with the sim's current answer. */
  async function hover(page: Page, x: number, z: number, item: number) {
    const p = await screenAt(page, x, z);
    await page.mouse.move(p.x, p.y, { steps: 4 });
    const readout = page.locator("#plan-item-readout");
    await expect(readout).toHaveAttribute("data-item", String(item));
    await expect(readout).toHaveAttribute("data-current", "true");
    return readout;
  }

  /** The newest item of any plan: the one the click before drew. */
  const newestItem = (page: Page) =>
    page.evaluate(() => {
      const plans = Array.from(window.cityCouncil.mirror.state?.plans.itemPlan ?? []);
      let last = -1;
      plans.forEach((p, id) => {
        if (p >= 0) last = id;
      });
      return last;
    });

  const liveSegments = (page: Page) => page.evaluate(() => Array.from(window.cityCouncil.mirror.state?.roads.segFlags ?? []).filter((f) => (f & 1) !== 0).length);

  test("names the plan and the player over a road, an upgrade and a removal, and flags an upgrade whose road is bulldozed", async ({ page }, testInfo) => {
    await openCity(page, houseCity(), { name: "Readout town" });
    // Paused, so nothing changes under the plan but what the test does. Commands still apply.
    expect(await page.evaluate(() => window.cityCouncil.sendCommand("SetSpeed", { speed: 0 }))).toEqual({ ok: true });
    await expect(page.locator("#sim-speed")).toHaveText("paused");
    await look(page, 4320, 4520, 420);
    const player = await page.evaluate(() => window.cityCouncil.mirror.playerId);
    const drawnBy = `Plan 1 · drawn by ${player}`;

    await page.keyboard.press("KeyF");
    await page.keyboard.press("KeyR");
    await page.keyboard.press("KeyX");
    await page.keyboard.press("KeyT");
    await clickAt(page, 4200, 4420);
    await clickAt(page, 4392, 4420);
    await expect.poll(() => drawn(page)).toBe("road:1,upgrade:0,removeRoad:0,removeBuilding:0");
    const road = await newestItem(page);
    await page.keyboard.press("KeyV");
    await page.keyboard.press("KeyX");
    await clickAt(page, 4240, 4480);
    await expect.poll(() => drawn(page)).toBe("road:1,upgrade:1,removeRoad:0,removeBuilding:0");
    const upgrade = await newestItem(page);
    await page.keyboard.press("KeyB");
    await clickAt(page, 4300, 4600);
    await expect.poll(() => drawn(page)).toBe("road:1,upgrade:1,removeRoad:1,removeBuilding:0");
    const removal = await newestItem(page);
    // No tool, so the pointer reads what is under it.
    await page.keyboard.press("KeyB");
    await away(page);

    await test.step("over the planned road", async () => {
      const r = await hover(page, 4300, 4420, road);
      await expect(r).toHaveAttribute("data-kind", "road");
      await expect(r).toHaveAttribute("data-state", "ok");
      await expect(r).toContainText("Planned avenue");
      await expect(r.locator("#plan-item-plan")).toHaveText(drawnBy);
      expect(Number(await r.getAttribute("data-cost"))).toBeGreaterThan(0);
      await shoot(page, testInfo, "a planned road");
    });

    await test.step("over the upgrade", async () => {
      const r = await hover(page, 4240, 4480, upgrade);
      await expect(r).toHaveAttribute("data-kind", "upgrade");
      await expect(r).toHaveAttribute("data-state", "ok");
      await expect(r).toContainText("Planned upgrade to avenue");
      await expect(r.locator("#plan-item-plan")).toHaveText(drawnBy);
      await shoot(page, testInfo, "an upgrade");
    });

    await test.step("over the removal", async () => {
      const r = await hover(page, 4300, 4600, removal);
      await expect(r).toHaveAttribute("data-kind", "removeRoad");
      await expect(r).toContainText("Planned removal of street");
      await expect(r.locator("#plan-item-plan")).toHaveText(drawnBy);
      await shoot(page, testInfo, "a removal");
    });

    await test.step("bulldozing the street the upgrade names flags the upgrade with the reason", async () => {
      await away(page);
      // The switch off, so the bulldozer removes the street for real.
      await page.keyboard.press("KeyF");
      await expect(page.locator("#plan-switch")).toHaveAttribute("aria-pressed", "false");
      await page.keyboard.press("KeyB");
      const before = await liveSegments(page);
      await clickAt(page, 4240, 4480);
      await expect.poll(() => liveSegments(page)).not.toBe(before);
      await page.keyboard.press("KeyB");
      const r = await hover(page, 4240, 4480, upgrade);
      await expect(r).toHaveAttribute("data-state", "flagged");
      await expect(r).toHaveAttribute("data-cost", "");
      await expect(r.locator("#plan-item-reason")).toHaveText("The road this changes has been removed or changed since it was planned");
      await expect(r.locator("#plan-item-plan")).toHaveText(drawnBy);
      await shoot(page, testInfo, "a flagged upgrade");
    });
  });
});
