import { mkdirSync, writeFileSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import {
  CELL_OPEN,
  INTERCHANGE_BALANCE,
  ZONING_BALANCE,
  cellCorners,
  cellStatuses,
  createState,
  fundCity,
  generateTerrain,
  heightAt,
  roadTypeIndex,
  serialize,
  step,
  submit,
  syncCells,
  type SimState,
} from "../packages/sim/src/index";
import { buildEverySide, finishConstruction } from "./building-fixtures";
import { SEED, groundAt } from "./road-fixtures";
import { frames, openCity } from "./helpers";

// Issue M5.6-16 (#827), part 2: the roundabout tool. In a city with four
// streets meeting at a junction and houses on its corners, the player
// turns the tool on with Shift U, points at the junction and sees the ring
// that fits and the corner lots it takes, clicks to open it as a draft,
// drags the radius handle out, and builds it. The treasury falls by the
// cost the plan panel showed.
//
// The city is built in Node with the sim and saved paused, and the page
// holds the worker's clock (`?heldclock`), so the sim steps only when the
// spec says and nothing moves between the draft's price and the charge.

type Vec3 = readonly [number, number, number];
declare const document: { body: { dataset: Record<string, string | undefined> } };
declare const window: {
  cityCouncil: {
    advance(steps: number): Promise<number>;
    mirror: { state: { budget: { treasury: number }; roads: { segType: ArrayLike<number>; segFlags: ArrayLike<number> }; plans: { planFlags: ArrayLike<number> } } | null };
    camera: Promise<{ rig: { setPose(position: Vec3, target: Vec3): void }; project(x: number, y: number, z: number): { x: number; y: number } }>;
  };
};

test.use({ viewport: { width: 1280, height: 800 } });
test.setTimeout(120_000);

const terrain = generateTerrain(SEED);
/** Screenshots also land here, for the pull request's evidence page. */
const EVIDENCE = process.env["ROUNDABOUT_TOOL_EVIDENCE_DIR"];
const RINGS = ["roundabout1", "roundabout2", "roundabout3"].map(roadTypeIndex);
/** The junction: the generator tests' place, on dry, nearly flat ground. */
const [X, Z] = [4400, 4700];
const { minRadius: SMALLEST } = INTERCHANGE_BALANCE.roundabout;

let seq = 0;
function build(state: SimState, payload: unknown): void {
  const result = submit(state, { seq: ++seq, playerId: "fixture", type: "BuildRoad", payload });
  if (!result.ok) throw new Error(`fixture road ${JSON.stringify(payload)} refused: ${result.reason}`);
  do step(state);
  while (state.pending.length > 0);
}

/** A funded city with four streets meeting at (X, Z), and houses on the cells within `near` metres of it. */
function fourWay(near: number): { state: SimState; houses: number } {
  const state = createState(SEED);
  fundCity(state, 1_000_000_000);
  for (const [dx, dz] of [
    [1, 0],
    [0, 1],
    [-1, 0],
    [0, -1],
  ] as const) {
    build(state, { from: { x: X, z: Z }, to: { x: X + 200 * dx, z: Z + 200 * dz }, type: "street" });
  }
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
          const x = ((c[0] ?? 0) + (c[2] ?? 0) + (c[4] ?? 0) + (c[6] ?? 0)) / 4;
          const z = ((c[1] ?? 0) + (c[3] ?? 0) + (c[5] ?? 0) + (c[7] ?? 0)) / 4;
          const i = start + (place * 2 + side) * depth + d;
          if (status[i] !== CELL_OPEN || Math.hypot(x - X, z - Z) > near) continue;
          zone[i] = 1;
          density[i] = 1;
        }
      }
    }
  }
  const houses = buildEverySide(state).reduce((a, b) => a + b, 0);
  finishConstruction(state);
  state.speed = 0;
  return { state, houses };
}

async function look(page: Page, x: number, z: number, height: number, back = 0.6): Promise<void> {
  const g = groundAt(x, z);
  await page.evaluate(async ([p, t]) => (await window.cityCouncil.camera).rig.setPose(p, t), [[x, g + height, z + height * back], [x, g, z]] as const);
  await frames(page, 4);
}

async function screenAt(page: Page, x: number, z: number): Promise<{ x: number; y: number }> {
  const h = Math.max(heightAt(terrain, x, z), terrain.waterLevel);
  return page.evaluate(async ([x, y, z]) => (await window.cityCouncil.camera).project(x, y, z), [x, h, z] as const);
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

const treasury = (page: Page) => page.evaluate(() => window.cityCouncil.mirror.state?.budget.treasury ?? NaN);

const ringsBuilt = (page: Page) =>
  page.evaluate((types) => {
    const r = window.cityCouncil.mirror.state?.roads;
    if (!r) return 0;
    let n = 0;
    for (let s = 0; s < r.segFlags.length; s++) if (((r.segFlags[s] ?? 0) & 1) !== 0 && types.includes(r.segType[s] ?? -1)) n++;
    return n;
  }, RINGS);

const handle = (page: Page) => page.evaluate(() => JSON.parse(document.body.dataset["roundaboutHandle"] || "null") as { x: number; z: number; value: number; dx: number; dz: number } | null);

test("the roundabout tool drafts a ring at a four-way junction, its handle makes it wider, and it builds at the price shown", async ({ page }, testInfo) => {
  const { state, houses } = fourWay(45);
  expect(houses).toBeGreaterThan(0);
  await openCity(page, serialize(state), { query: "webgl&heldclock", name: "Roundabout tool" });
  await look(page, X, Z, 170);
  await page.keyboard.press("Shift+KeyU");
  await expect(page.locator("#roundabout-tool")).toHaveAttribute("aria-pressed", "true");

  await test.step("hovering the junction shows the ring that fits and the corner lots it takes", async () => {
    const p = await screenAt(page, X, Z);
    await page.mouse.move(p.x - 30, p.y - 30);
    await page.mouse.move(p.x + 4, p.y + 4, { steps: 4 });
    await frames(page, 3);
    const readout = page.locator("#roundabout-readout");
    await expect(readout).toHaveAttribute("data-kind", "draft");
    await expect(readout).toHaveAttribute("data-arms", "4");
    await expect(readout).toHaveAttribute("data-radius", String(SMALLEST));
    // The ring's lots are priced by the sim's rehearsal: they arrive a little after the outline.
    await expect.poll(() => page.evaluate(() => document.body.dataset["planTakes"] ?? "")).not.toBe("");
    await frames(page, 3);
    await attach(page, testInfo, "hovering a four-way junction: the ring that fits and the corner lots it takes");
    // Away from any junction the tool shows nothing.
    const away = await screenAt(page, X + 90, Z + 60);
    await page.mouse.move(away.x, away.y, { steps: 4 });
    await frames(page, 3);
    await expect(page.locator("#roundabout-readout")).toHaveCount(0);
  });

  await test.step("a click opens the draft with its cost and the buildings it takes", async () => {
    const p = await screenAt(page, X, Z);
    await page.mouse.move(p.x, p.y, { steps: 4 });
    await frames(page, 2);
    await page.mouse.click(p.x, p.y);
    const draft = page.locator("#roundabout-draft");
    await expect(draft).toHaveAttribute("data-ok", "true");
    await expect(draft).toHaveAttribute("data-current", "true");
    await expect(draft).toHaveAttribute("data-radius", String(SMALLEST));
    await expect(draft).toHaveAttribute("data-lanes", "1");
    expect(Number(await draft.getAttribute("data-taken"))).toBeGreaterThan(0);
    await page.mouse.move(10, 400);
    await frames(page, 3);
    await attach(page, testInfo, "the ring as a draft, with its radius handle, and its cost and the buildings it takes in the plan panel");
  });

  await test.step("dragging the radius handle out makes the ring wider", async () => {
    const h = await handle(page);
    if (!h) throw new Error("no handle");
    const from = await screenAt(page, h.x, h.z);
    const to = await screenAt(page, X + h.dx * 24, Z + h.dz * 24);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 12 });
    await page.mouse.up();
    const draft = page.locator("#roundabout-draft");
    await expect.poll(async () => Number(await draft.getAttribute("data-radius"))).toBeGreaterThan(20);
    await expect(draft).toHaveAttribute("data-ok", "true");
    await expect(draft).toHaveAttribute("data-current", "true");
    await page.mouse.move(10, 400);
    await frames(page, 3);
    await attach(page, testInfo, `the handle dragged out: a ring of ${await draft.getAttribute("data-radius")} m`);
  });

  await test.step("Build stores the draft as one plan and builds it: the treasury falls by the draft's net cost", async () => {
    const draft = page.locator("#roundabout-draft");
    const net = Number(await draft.getAttribute("data-net"));
    expect(net).toBeGreaterThan(0);
    const before = await treasury(page);
    await expect(page.locator("#roundabout-build")).toBeEnabled();
    await page.locator("#roundabout-build").click();
    await expect
      .poll(async () => {
        await page.evaluate(() => window.cityCouncil.advance(1));
        return ringsBuilt(page);
      })
      .toBeGreaterThanOrEqual(8);
    await expect(page.locator("#roundabout-draft")).toHaveCount(0);
    expect(before - (await treasury(page))).toBe(net);
    // The plan the draft was stored as goes once it is built: no empty "Roundabout 1" is left in the panel.
    await expect.poll(() => page.evaluate(() => Array.from(window.cityCouncil.mirror.state?.plans.planFlags ?? []).filter((f) => f !== 0).length)).toBe(0);
    // Plan mode, which the draft turned on, goes off with it, so the next road is not drawn into a plan unseen.
    await expect(page.locator("#plan-switch")).toHaveAttribute("aria-pressed", "false");
    await page.keyboard.press("Escape");
    await page.mouse.move(10, 400);
    await look(page, X, Z, 150);
    await frames(page, 6);
    await attach(page, testInfo, "the roundabout built");
  });
});

test("a radius the junction refuses keeps the slider, and sliding back clears the error", async ({ page }, testInfo) => {
  // Large avenues, the east one drawn in two strokes joined 24 m out: a ring of more than 14 m leaves under 10 m of the first.
  const state = createState(SEED);
  fundCity(state, 1_000_000_000);
  const at = (x: number, z: number) => ({ x: X + x, z: Z + z });
  for (const [from, to] of [
    [at(0, 0), at(24, 0)],
    [at(24, 0), at(200, 0)],
    [at(0, 0), at(0, 200)],
    [at(0, 0), at(-200, 0)],
    [at(0, 0), at(0, -200)],
  ]) {
    build(state, { from, to, type: "largeAvenue" });
  }
  state.speed = 0;
  await openCity(page, serialize(state), { query: "webgl&heldclock", name: "Roundabout radius" });
  await look(page, X, Z, 170);
  await page.keyboard.press("Shift+KeyU");
  const p = await screenAt(page, X, Z);
  await page.mouse.move(p.x - 30, p.y - 30);
  await page.mouse.move(p.x + 4, p.y + 4, { steps: 4 });
  await expect(page.locator("#roundabout-readout")).toHaveAttribute("data-kind", "draft");
  await page.mouse.click(p.x + 4, p.y + 4);

  const draft = page.locator("#roundabout-draft");
  const slider = page.locator("#roundabout-radius");
  await expect(draft).toHaveAttribute("data-ok", "true");
  await expect(draft).toHaveAttribute("data-lanes", "3");
  await slider.focus();
  for (let i = 0; i < 8; i++) await page.keyboard.press("ArrowRight");
  await expect(page.locator("#roundabout-refused")).toContainText("would leave less than 10 m of a large avenue");
  await frames(page, 3);
  await attach(page, testInfo, "a radius the junction refuses");
  await expect(slider).toBeVisible();
  await expect(draft).toHaveAttribute("data-lanes", "3");
  // The same slider, still focused: the keys that took it too far bring it back.
  for (let i = 0; i < 8; i++) await page.keyboard.press("ArrowLeft");
  await expect(draft).toHaveAttribute("data-ok", "true");
  await expect(draft).toHaveAttribute("data-radius", String(SMALLEST));
  await expect(page.locator("#roundabout-refused")).toHaveCount(0);
  await expect(draft).toHaveAttribute("data-current", "true");
  await frames(page, 3);
  await attach(page, testInfo, "the radius brought back: the ring fits again");
});
