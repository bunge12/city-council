import { writeFileSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { createState, fundCity, generateTerrain, heightAt } from "../packages/sim/src/index";
import { SEED, buildRoads, groundAt } from "./road-fixtures";
import { MENU_SHIFT } from "./dock";
import { frames, openCity } from "./helpers";

// #967: the road tool's Auto level. A street drawn on Auto between two
// streets on either side of a hill keeps one even grade and goes through the
// hill in a tunnel, with a portal at each end. One drawn across a valley
// keeps its grade over it on a bridge. On the ground the same streets are
// refused as too steep.

type Vec3 = readonly [number, number, number];
declare const window: {
  cityCouncil: {
    mirror: {
      state: {
        log: { type: string }[];
        roads: { segLevelA: ArrayLike<number>; segLevelB: ArrayLike<number>; segFlags: ArrayLike<number> };
      } | null;
    };
    camera: Promise<{
      rig: { setPose(position: Vec3, target: Vec3): void };
      project(x: number, y: number, z: number): { x: number; y: number };
    }>;
  };
};

test.use({ viewport: { width: 1280, height: 800 } });
test.setTimeout(120_000);

const terrain = generateTerrain(SEED);

/** Seed 2026's hill north to south along x = 1950, 75 m above the line between its feet, with a street coming up to each end. */
const HILL = { x: 1950, z0: 4550, z1: 5050 };
/** And a valley north to south along x = 1800, 51 m under the line between its rims. */
const VALLEY = { x: 1800, z0: 5550, z1: 5950 };
/** How far the street at each end runs on, metres. */
const APPROACH = 80;

/** Looks at (x, z) from `height` metres up, `back` times as far to the south as up and `side` times as far to the east. */
async function look(page: Page, x: number, z: number, height: number, back = 0.75, side = 0): Promise<void> {
  const g = groundAt(x, z);
  const shift = height * MENU_SHIFT;
  await page.evaluate(
    async ([p, t]) => (await window.cityCouncil.camera).rig.setPose(p, t),
    [
      [x + height * side, g + height, z + height * back + shift],
      [x, g, z + shift],
    ] as const,
  );
  await frames(page);
}

async function screenAt(page: Page, x: number, z: number): Promise<{ x: number; y: number }> {
  const y = heightAt(terrain, x, z);
  return page.evaluate(async ([x, y, z]) => (await window.cityCouncil.camera).project(x, y, z), [x, y, z] as const);
}

async function hover(page: Page, x: number, z: number): Promise<void> {
  const p = await screenAt(page, x, z);
  await page.mouse.move(p.x, p.y, { steps: 4 });
  await frames(page);
}

async function click(page: Page, x: number, z: number): Promise<void> {
  await hover(page, x, z);
  const p = await screenAt(page, x, z);
  await page.mouse.click(p.x, p.y);
  await frames(page);
}

async function logLength(page: Page): Promise<number> {
  return page.evaluate(() => window.cityCouncil.mirror.state?.log.length ?? 0);
}

/** Each live segment's level at node A, in id order. */
async function levels(page: Page): Promise<number[]> {
  return page.evaluate(() => {
    const net = window.cityCouncil.mirror.state?.roads;
    const out: number[] = [];
    if (!net) return out;
    for (let s = 0; s < net.segFlags.length; s++) if (((net.segFlags[s] ?? 0) & 1) === 1) out.push(net.segLevelA[s] ?? 0);
    return out;
  });
}

async function attach(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const path = testInfo.outputPath(`${name.replace(/[^a-z0-9]+/gi, "-")}.png`);
  writeFileSync(path, await page.screenshot());
  await testInfo.attach(name, { path, contentType: "image/png" });
}

/** A city with a street coming up to each end of the hill's and the valley's lines, and money for a tunnel. */
function city() {
  const state = createState(SEED);
  fundCity(state, 1_000_000_000);
  buildRoads(state, [
    [[HILL.x, HILL.z0 - APPROACH], [HILL.x, HILL.z0], "street"],
    [[HILL.x, HILL.z1], [HILL.x, HILL.z1 + APPROACH], "street"],
    [[VALLEY.x, VALLEY.z0 - APPROACH], [VALLEY.x, VALLEY.z0], "street"],
    [[VALLEY.x, VALLEY.z1], [VALLEY.x, VALLEY.z1 + APPROACH], "street"],
  ]);
  return state;
}

test("a street on Auto between two streets either side of a hill goes through it in a tunnel", async ({ page }, testInfo) => {
  await openCity(page, city(), { name: "Auto level" });
  const logged = await logLength(page);
  const mid = (HILL.z0 + HILL.z1) / 2;
  await look(page, HILL.x, mid, 520, 0.3, 0.9);
  await page.keyboard.press("KeyR");
  await page.keyboard.press("KeyZ");
  const readout = page.locator("#road-readout");

  // On the ground the street would climb over the hill, and is refused.
  await click(page, HILL.x, HILL.z0);
  await hover(page, HILL.x, HILL.z1);
  await expect(readout).toHaveAttribute("data-ok", "false");
  await expect(readout).toContainText("Too steep");
  await attach(page, testInfo, "1 on the ground the street over the hill is too steep");

  const level = page.locator("#road-level");
  await page.locator("#road-level-auto").click();
  await expect(level).toHaveAttribute("data-level", "auto");
  await expect(level).toHaveText("Auto");
  await expect(page.locator("#road-level-auto")).toHaveAttribute("aria-pressed", "true");
  await hover(page, HILL.x, HILL.z1);
  await expect(readout).toHaveAttribute("data-ok", "true");
  await expect(page.locator("#road-tunnel")).toContainText("Tunnel");
  expect(Number(await readout.getAttribute("data-tunnel"))).toBeGreaterThan(300);
  await attach(page, testInfo, "2 on Auto the preview runs through the hill in a tunnel");
  await click(page, HILL.x, HILL.z1);
  await expect.poll(() => logLength(page)).toBe(logged + 1);
  // The tunnel is one segment at its own level, joined to the street at each end.
  expect((await levels(page)).filter((l) => l === 6)).toHaveLength(1);
  await page.keyboard.press("Escape");
  await page.mouse.move(20, 400);

  // From the side, low, to see the street go into the hill and come out.
  await look(page, HILL.x, mid - 60, 200, -0.2, 1.7);
  await attach(page, testInfo, "3 the tunnel through the hill from the side");
  // From the north, down the street that comes up to it.
  await look(page, HILL.x, HILL.z0 + 10, 35, -2.2, 0.5);
  await attach(page, testInfo, "4 the north portal");
  await look(page, HILL.x, mid, 520, 0.3, 0.9);
  await page.keyboard.press("Digit6");
  await frames(page);
  await attach(page, testInfo, "5 the tunnel in the underground view");
  await page.keyboard.press("Digit6");
});

test("a street on Auto across a valley keeps its grade on a bridge", async ({ page }, testInfo) => {
  await openCity(page, city(), { name: "Auto level" });
  const logged = await logLength(page);
  const mid = (VALLEY.z0 + VALLEY.z1) / 2;
  await look(page, VALLEY.x, mid, 480, 0.3, 0.9);
  await page.keyboard.press("KeyR");
  await page.keyboard.press("KeyZ");
  const readout = page.locator("#road-readout");
  await click(page, VALLEY.x, VALLEY.z0);
  await hover(page, VALLEY.x, VALLEY.z1);
  await expect(readout).toHaveAttribute("data-ok", "false");
  await expect(readout).toContainText("Too steep");
  await attach(page, testInfo, "1 on the ground the street into the valley is too steep");

  await page.locator("#road-level-auto").click();
  await hover(page, VALLEY.x, VALLEY.z1);
  await expect(readout).toHaveAttribute("data-ok", "true");
  await expect(page.locator("#road-bridge")).toContainText("Bridge");
  expect(Number(await readout.getAttribute("data-bridge"))).toBeGreaterThan(200);
  await attach(page, testInfo, "2 on Auto the preview crosses the valley on a bridge");
  await click(page, VALLEY.x, VALLEY.z1);
  await expect.poll(() => logLength(page)).toBe(logged + 1);
  expect((await levels(page)).filter((l) => l === 5)).toHaveLength(1);
  await page.keyboard.press("Escape");
  await page.mouse.move(20, 400);

  // From the side, low, across the valley, to see the deck on its piers.
  await look(page, VALLEY.x, mid, 60, 0.1, 4);
  await attach(page, testInfo, "3 the bridge over the valley on its piers");
  await look(page, VALLEY.x, mid, 160, 0.4, 1.6);
  await attach(page, testInfo, "4 the bridge from higher");
});
