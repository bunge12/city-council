import { writeFileSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { createState } from "../packages/sim/src/index";
import { openCity } from "./helpers";
import { SEED } from "./road-fixtures";

// Issue 47: the build dock. With no tool on it shows only the road button.
// The road tools open in a menu above it, in labelled groups: bulldoze and
// upgrade are actions, and the grid is a build mode beside straight, curved
// and continuous.

declare const document: { body: { dataset: Record<string, string | undefined> } };

test.use({ viewport: { width: 1280, height: 800 } });
test.setTimeout(120_000);

async function open(page: Page): Promise<void> {
  await page.goto("/?webgl");
  await page.waitForFunction(() => document.body.dataset["renderReady"] === "true", null, { timeout: 60_000 });
  await page.addStyleTag({ content: ".notes { display: none !important; }" });
}

async function attach(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const path = testInfo.outputPath(`${name.replace(/[^a-z0-9]+/gi, "-")}.png`);
  writeFileSync(path, await page.screenshot());
  await testInfo.attach(name, { path, contentType: "image/png" });
}

/** The road tray's groups, which show whichever of the road, upgrade and grid tools is on (#669). */
const ALL_GROUPS = ["Action", "Level", "Shape", "Road tools", "Snapping", "Road type"];

/** Group labels of the menu, top to bottom. */
async function groups(page: Page, menu: string): Promise<string[]> {
  return page.locator(`${menu} .menu-group`).evaluateAll((els) => els.map((e) => e.getAttribute("aria-label") ?? ""));
}

test("the dock shows only the road button until a road tool is on, and opens the road menu above it", async ({ page }, testInfo) => {
  await open(page);
  await expect(page.locator("#road-tool")).toBeVisible();
  // The bulldozer has its own button beside the road's (issue 116).
  await expect(page.locator("#bulldoze-tool")).toBeVisible();
  for (const id of ["#road-menu", "#bulldoze-menu", "#road-type-street", "#draw-mode-straight", "#grid-tool", "#guide-angle"]) {
    await expect(page.locator(id)).toHaveCount(0);
  }
  // No hint explaining the buttons, with a tool on or off (issues 173, #332).
  await expect(page.locator("#build-bar .hint")).toHaveCount(0);
  await attach(page, testInfo, "1 the dock with no tool on");

  // The road tool: a tray above the road button, every option in a column on its left and the road types on its right (#669).
  await page.locator("#road-tool").click();
  await expect(page.locator("#road-menu")).toBeVisible();
  await expect(page.locator("#build-bar .hint")).toHaveCount(0);
  expect(await groups(page, "#road-menu")).toEqual(ALL_GROUPS);
  // The types sit under size tabs, opened on the type picked.
  await expect(page.locator("#road-size-small")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#road-type-street")).toBeVisible();
  await expect(page.locator("#road-type-avenue")).toHaveCount(0);
  await page.locator("#road-size-medium").click();
  await expect(page.locator("#road-type-avenue")).toBeVisible();
  // A type's key opens its tab.
  await page.locator("#road-size-large").click();
  await page.keyboard.press("KeyX");
  await expect(page.locator("#road-size-medium")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#road-type-avenue")).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("KeyZ");
  await expect(page.locator("#road-size-small")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#road-type-street")).toHaveAttribute("aria-pressed", "true");
  // So does the key of the type already picked.
  await page.locator("#road-size-large").click();
  await page.keyboard.press("KeyZ");
  await expect(page.locator("#road-size-small")).toHaveAttribute("aria-selected", "true");
  const menu = await page.locator("#road-menu").boundingBox();
  const button = await page.locator("#road-tool").boundingBox();
  const dock = await page.getByRole("group", { name: "Tools", exact: true }).boundingBox();
  if (!menu || !button || !dock) throw new Error("menu, button or dock not laid out");
  expect(menu.y + menu.height).toBeLessThanOrEqual(button.y);
  expect(menu.x).toBeLessThanOrEqual(button.x);
  expect(menu.x + menu.width).toBeGreaterThan(button.x + button.width);
  // Centred over the dock's buttons, not hanging off the road button (issue #332).
  expect(Math.abs(menu.x + menu.width / 2 - (dock.x + dock.width / 2))).toBeLessThanOrEqual(1);
  await attach(page, testInfo, "2 the road menu above the road button");

  // The bulldozer closes the road menu and opens none: it takes roads and buildings alike (#669). Pressing it again turns it off.
  await page.locator("#bulldoze-tool").click();
  await expect(page.locator("#bulldoze-tool")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#road-menu")).toHaveCount(0);
  await expect(page.locator("#bulldoze-menu")).toHaveCount(0);
  await attach(page, testInfo, "3 bulldoze on");
  await page.locator("#bulldoze-tool").click();
  await expect(page.locator("#bulldoze-tool")).toHaveAttribute("aria-pressed", "false");
  await page.locator("#road-tool").click();
  await expect(page.locator("#road-tool")).toHaveAttribute("aria-pressed", "true");

  // Upgrade keeps every option in sight, and Build goes back to drawing roads (#669).
  await page.keyboard.press("KeyV");
  await expect(page.locator("#upgrade-tool")).toHaveAttribute("aria-pressed", "true");
  expect(await groups(page, "#road-menu")).toEqual(ALL_GROUPS);
  await page.locator("#road-build").click();
  await expect(page.locator("#road-tool")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#upgrade-tool")).toHaveAttribute("aria-pressed", "false");

  // The grid is a road tool: the tray stays, with the grid's sizes.
  await page.keyboard.press("KeyG");
  await expect(page.locator("#grid-tool")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#draw-mode-straight")).toHaveAttribute("aria-pressed", "false");
  expect(await groups(page, "#road-menu")).toEqual(ALL_GROUPS);
  await expect(page.locator("#road-menu #grid-panel")).toBeVisible();
  await attach(page, testInfo, "4 the grid as a build mode");
  // Pressing it again goes back to drawing roads.
  await page.locator("#grid-tool").click();
  await expect(page.locator("#draw-mode-straight")).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("KeyG");

  // Escape closes it, and the dock is clean again.
  await page.keyboard.press("Escape");
  await expect(page.locator("#road-menu")).toHaveCount(0);
  await expect(page.locator("#grid-tool")).toHaveCount(0);
});

test("a city opens in the district band", async ({ page }, testInfo) => {
  await open(page);
  await expect.poll(() => page.evaluate(() => document.body.dataset["zoomBand"])).toBe("district");
  await attach(page, testInfo, "a new city opens in the district band");
});

test("the dock covers neither corner card, with City Hall still locked", async ({ page }, testInfo) => {
  await openCity(page, createState(SEED), { name: "Dock" });
  await expect(page.locator("#landmark-tool")).toHaveAttribute("data-locked", "true");
  const box = async (selector: string) => {
    const found = await page.locator(selector).boundingBox();
    if (!found) throw new Error(`${selector} is not on the page`);
    return found;
  };
  for (const width of [1280, 1100]) {
    await page.setViewportSize({ width, height: 800 });
    const dock = await box("#build-bar .dock");
    for (const card of [".city-status", ".game-clock"]) {
      const at = await box(card);
      const apart = dock.x + dock.width <= at.x || at.x + at.width <= dock.x || dock.y + dock.height <= at.y;
      expect(apart, `the dock and ${card} at ${width} wide: ${JSON.stringify({ dock, card: at })}`).toBe(true);
    }
    // Every tile's name stays on one line, so they are all as tall.
    expect(dock.height).toBeLessThan(60);
    await attach(page, testInfo, `the dock at ${width} wide with City Hall locked`);
  }
});
