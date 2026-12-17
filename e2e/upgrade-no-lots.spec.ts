import { mkdirSync, writeFileSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CELL_OPEN, CUSTOM_TYPE_BASE, ROAD_TYPES, cellStatuses, createState, creditMilestones, fundCity, generateTerrain, heightAt, step, submit, syncCells, type SimState } from "../packages/sim/src/index";
import { buildEverySide, finishConstruction } from "./building-fixtures";
import { SEED, groundAt } from "./road-fixtures";
import { frames, openCity } from "./helpers";

// Issue M5.6-08 (#819): an upgrade inside one width class keeps the road's
// edge and takes no lots. The builder's walkthrough from the PRD: a road of
// the city's own type, two lanes on 18 m, with houses on both sides; the
// upgrade tool with the avenue picked says "Takes no lots", and the click,
// with the sim paused, leaves every house where it stood and four lanes on
// the road. The same road hovered with the large avenue, a wider class,
// and with the street, a narrower one, marks the houses and counts them.
//
// The city is built in Node with the sim and opened as a city file. The page
// holds the worker's clock (`?heldclock`), so nothing grows or goes between
// the hover and the click.

type Vec3 = readonly [number, number, number];
declare const window: {
  cityCouncil: {
    advance(steps: number): Promise<number>;
    mirror: {
      state: {
        buildings: { flags: Uint8Array; builtAt: Float64Array; firstSeg: ArrayLike<number>; firstPlace: ArrayLike<number>; firstSide: ArrayLike<number> };
        roads: { segType: ArrayLike<number>; segFlags: ArrayLike<number> };
        budget: { treasury: number };
      } | null;
    };
    camera: Promise<{ rig: { setPose(position: Vec3, target: Vec3): void }; project(x: number, y: number, z: number): { x: number; y: number } }>;
  };
};

test.use({ viewport: { width: 1280, height: 800 } });
test.setTimeout(150_000);

const terrain = generateTerrain(SEED);
const EVIDENCE = process.env["UPGRADE_NO_LOTS_EVIDENCE_DIR"];
/** The road: west to east along z = Z, from X0 to X1. */
const [X0, X1, Z] = [4200, 4392, 4600];
/** Two lanes on 18 m: the medium class's six slots with a verge either side of the lanes. */
const WIDE_STREET = ["sidewalk", "verge", "lane-backward", "lane-forward", "verge", "sidewalk"];
const AVENUE = ROAD_TYPES.findIndex((t) => t.id === "avenue");

let seq = 0;
function run(state: SimState, type: string, payload: unknown): void {
  const result = submit(state, { seq: ++seq, playerId: "fixture", type, payload });
  if (!result.ok) throw new Error(`fixture ${type} ${JSON.stringify(payload)} refused: ${result.reason}`);
  do step(state);
  while (state.pending.length > 0);
}

/** A city with the wide street of the city's own type, and houses on both its sides. Returns how many houses. */
function wideStreetCity(): { state: SimState; houses: number } {
  const state = createState(SEED);
  creditMilestones(state);
  fundCity(state, 1_000_000_000);
  run(state, "CreateRoadType", { name: "Wide street", class: "medium", slots: WIDE_STREET });
  run(state, "BuildRoad", { from: { x: X0, z: Z }, to: { x: X1, z: Z }, type: "custom:1" });
  // Zone both sides of that one road, every open cell, low density homes, and put houses on them.
  syncCells(state);
  const seg = Array.from(state.roads.segType).findIndex((t, s) => t >= CUSTOM_TYPE_BASE && ((state.roads.segFlags[s] ?? 0) & 1) !== 0);
  if (seg < 0) throw new Error("the wide street was not built");
  const status = cellStatuses(state);
  const { offset, zone, density } = state.cells;
  for (let i = offset[seg] ?? 0; i < (offset[seg + 1] ?? 0); i++) {
    if (status[i] !== CELL_OPEN) continue;
    zone[i] = 1;
    density[i] = 1;
  }
  const houses = buildEverySide(state).reduce((a, b) => a + b, 0);
  finishConstruction(state);
  state.speed = 0;
  return { state, houses };
}

async function look(page: Page, x: number, z: number, height: number): Promise<void> {
  const g = groundAt(x, z);
  await page.evaluate(async ([p, t]) => (await window.cityCouncil.camera).rig.setPose(p, t), [[x, g + height, z + height * 0.75], [x, g, z]] as const);
  await frames(page, 6);
}

async function moveTo(page: Page, x: number, z: number): Promise<void> {
  const h = Math.max(heightAt(terrain, x, z), terrain.waterLevel);
  const p = await page.evaluate(async ([x, y, z]) => (await window.cityCouncil.camera).project(x, y, z), [x, h, z] as const);
  await page.mouse.move(p.x - 10, p.y - 10);
  await page.mouse.move(p.x, p.y, { steps: 4 });
  await frames(page, 3);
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

/** Each live building's id, when it was built and the cell it starts on: the same ground, compared by id and built-at. */
const standing = (page: Page) =>
  page.evaluate(() => {
    const b = window.cityCouncil.mirror.state?.buildings;
    if (!b) return [];
    const out: string[] = [];
    for (let id = 0; id < b.flags.length; id++) if (((b.flags[id] ?? 0) & 1) !== 0) out.push(`${id}@${b.builtAt[id]}:${b.firstSeg[id]}/${b.firstSide[id]}/${b.firstPlace[id]}`);
    return out;
  });

test("an upgrade inside one width class takes no lots: two lanes on 18 m become an avenue with every house where it stood", async ({ page }, testInfo) => {
  const { state, houses } = wideStreetCity();
  expect(houses).toBeGreaterThan(8);
  await openCity(page, state, { query: "webgl&heldclock", name: "Wide street" });
  await look(page, (X0 + X1) / 2, Z, 260);
  const before = await standing(page);
  expect(before).toHaveLength(houses);
  await attach(page, testInfo, "two lanes on 18 m, the city's own type, with houses both sides");

  await test.step("with the avenue picked, the upgrade tool says it takes no lots", async () => {
    await page.keyboard.press("KeyV");
    await page.keyboard.press("KeyX");
    await expect(page.locator("#upgrade-tool")).toHaveAttribute("aria-pressed", "true");
    // Shift takes the whole road, as one segment.
    await page.keyboard.down("Shift");
    await moveTo(page, (X0 + X1) / 2, Z);
    const readout = page.locator("#edit-readout");
    await expect(readout).toHaveAttribute("data-kind", "upgrade");
    await expect(readout).toHaveAttribute("data-ok", "true");
    await expect(readout).toHaveAttribute("data-keeps-edge", "true");
    await expect(readout).toHaveAttribute("data-clears", "0");
    await expect(page.locator("#edit-no-lots")).toHaveText("Takes no lots: the road keeps its edge");
    await expect(page.locator("#edit-clears")).toHaveCount(0);
    await attach(page, testInfo, "hovering with the avenue picked: takes no lots");
  });

  await test.step("the click upgrades it: every house on the same ground, and four lanes on the road", async () => {
    const price = Number(await page.locator("#edit-readout").getAttribute("data-price"));
    const money = await page.evaluate(() => window.cityCouncil.mirror.state?.budget.treasury ?? 0);
    await page.mouse.down();
    await page.mouse.up();
    await page.keyboard.up("Shift");
    await expect
      .poll(async () => {
        await page.evaluate(() => window.cityCouncil.advance(1));
        return page.evaluate((avenue) => {
          const r = window.cityCouncil.mirror.state?.roads;
          if (!r) return 0;
          let n = 0;
          for (let s = 0; s < r.segFlags.length; s++) if (((r.segFlags[s] ?? 0) & 1) !== 0 && r.segType[s] === avenue) n++;
          return n;
        }, AVENUE);
      })
      .toBeGreaterThan(0);
    // The cells beside the road settle over a few ticks, and a building whose lot no longer stood would go then: wait them out.
    await page.evaluate(() => window.cityCouncil.advance(20));
    await frames(page, 2);
    expect(await standing(page)).toEqual(before);
    // The price was charged; the ticks since may also have charged a day's upkeep or collected tax, so the figure is loose.
    const spent = money - (await page.evaluate(() => window.cityCouncil.mirror.state?.budget.treasury ?? 0));
    expect(spent).toBeGreaterThan(price * 0.9);
    expect(spent).toBeLessThan(price * 1.1);
    await page.mouse.move(640, 20);
    await frames(page, 6);
    await attach(page, testInfo, "after the click: an avenue, four lanes, every house where it stood");
  });

  await test.step("the same road with the large avenue picked, and with the street, marks the houses and counts them", async () => {
    for (const [key, name] of [
      ["Shift+KeyX", "large avenue, a wider class"],
      ["KeyZ", "street, a narrower class"],
    ] as const) {
      await page.keyboard.press(key);
      await moveTo(page, (X0 + X1) / 2 + 20, Z);
      const readout = page.locator("#edit-readout");
      await expect(readout).toHaveAttribute("data-ok", "true");
      await expect(readout).toHaveAttribute("data-keeps-edge", "false");
      const n = Number(await readout.getAttribute("data-clears"));
      expect(n, name).toBeGreaterThan(0);
      await expect(page.locator("#edit-clears")).toContainText(`${n} building`);
      await expect(page.locator("#edit-no-lots")).toHaveCount(0);
      await attach(page, testInfo, `hovering with the ${name} picked: the houses it takes`);
    }
  });
});
