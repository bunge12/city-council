import { test } from "@playwright/test";
import { PLAN_PANEL_STATE } from "./browser-state";
import { openCity } from "./helpers";
import { planTown } from "./plan-panel-city";
import { buildSelection, drawFirstPlan, plansAfterReload, secondPlanReserved, townGrowsAndChanges } from "./plan-panel-steps";

// M5-05: the plan cost panel and the plans list. The Plan switch opens the
// panel; the road and upgrade tools draw a plan through a town; the panel
// prices it with the sim's `previewPlan`, follows the town as it grows and
// changes, compares two plans, reserves one's corridor, and builds a part
// picked on the map. The steps are in plan-panel-steps.ts, for the M5
// close-out's walkthrough to run as its steps 1 to 5.
//
// Every demand bar is held, so the town's empty zoned ground fills within a
// game day or two (browser-state.ts).

test.use({ viewport: { width: 1280, height: 800 }, storageState: PLAN_PANEL_STATE });
test.setTimeout(300_000);

test("the plan panel prices a plan as the town changes, compares two, reserves one and builds a part", async ({ page }, testInfo) => {
  await openCity(page, planTown().bytes, { name: "Plan town" });
  const walk = await test.step("a plan through the town, priced, with the houses in its way highlighted", () => drawFirstPlan(page, testInfo));
  await test.step("a house grows in its path and raises eminent domain; the street it upgrades is bulldozed and the upgrade flagged", () => townGrowsAndChanges(page, testInfo, walk));
  await test.step("a second plan, both named, compared, and the second's corridor reserved", () => secondPlanReserved(page, testInfo, walk));
  await test.step("a part with nothing in its way picked and built for exactly its net cost, then undone", () => buildSelection(page, testInfo, walk));
  await test.step("the plans and their names come back after a reload, and a hidden plan stays hidden", () => plansAfterReload(page, walk));
});
