import { test } from "@playwright/test";
import { frameBudgetsAt } from "./frame-budgets";

// M5.5-04 (#657): Low's frame budgets on the scale town: see frame-budgets.ts.

test("Low's passes and render target memory at 1080p, and each band's draw calls and triangles, held to the frame budgets", async ({ page }, testInfo) => {
  await frameBudgetsAt(page, testInfo, "low");
});
