import { writeFileSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";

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

  // The road tool: four groups, in a menu that sits above the road button, the level beside Upgrade (M5-08).
  await page.locator("#road-tool").click();
  await expect(page.locator("#road-menu")).toBeVisible();
  await expect(page.locator("#build-bar .hint")).toHaveCount(0);
  expect(await groups(page, "#road-menu")).toEqual(["Actions", "Road type", "Build mode", "Snapping"]);
  const menu = await page.locator("#road-menu").boundingBox();
  const button = await page.locator("#road-tool").boundingBox();
  const dock = await page.getByRole("group", { name: "Tools" }).boundingBox();
  if (!menu || !button || !dock) throw new Error("menu, button or dock not laid out");
  expect(menu.y + menu.height).toBeLessThanOrEqual(button.y);
  expect(menu.x).toBeLessThanOrEqual(button.x);
  expect(menu.x + menu.width).toBeGreaterThan(button.x + button.width);
  // Centred over the dock's buttons, not hanging off the road button (issue #332).
  expect(Math.abs(menu.x + menu.width / 2 - (dock.x + dock.width / 2))).toBeLessThanOrEqual(1);
  await attach(page, testInfo, "2 the road menu above the road button");

  // The bulldozer closes the road menu and opens its own, with its filters; pressing it again turns it off.
  await page.locator("#bulldoze-tool").click();
  await expect(page.locator("#bulldoze-tool")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#road-menu")).toHaveCount(0);
  expect(await groups(page, "#bulldoze-menu")).toEqual(["Removes"]);
  const bulldozeMenu = await page.locator("#bulldoze-menu").boundingBox();
  if (!bulldozeMenu) throw new Error("bulldoze menu not laid out");
  expect(Math.abs(bulldozeMenu.x + bulldozeMenu.width / 2 - (dock.x + dock.width / 2))).toBeLessThanOrEqual(1);
  await expect(page.locator("#bulldoze-filter-building")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#bulldoze-filter-road")).toHaveAttribute("aria-pressed", "true");
  await attach(page, testInfo, "3 bulldoze on");
  await page.locator("#bulldoze-tool").click();
  await expect(page.locator("#bulldoze-tool")).toHaveAttribute("aria-pressed", "false");
  await page.locator("#road-tool").click();
  await expect(page.locator("#road-tool")).toHaveAttribute("aria-pressed", "true");

  // Upgrade shows the road type it upgrades to.
  await page.keyboard.press("KeyV");
  expect(await groups(page, "#road-menu")).toEqual(["Actions", "Road type"]);

  // The grid is a build mode: the menu stays, with the grid's sizes and no snapping toggles.
  await page.keyboard.press("KeyG");
  await expect(page.locator("#grid-tool")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#draw-mode-straight")).toHaveAttribute("aria-pressed", "false");
  expect(await groups(page, "#road-menu")).toEqual(["Actions", "Road type", "Build mode"]);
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
