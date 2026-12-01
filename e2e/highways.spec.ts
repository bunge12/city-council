import { mkdirSync, writeFileSync } from "node:fs";
import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import {
  HIGHWAY_SIDE,
  MILESTONES,
  createState,
  creditMilestones,
  fundCity,
  generateTerrain,
  grantFor,
  heightAt,
  planRoad,
  roadTypeIndex,
  serialize,
  unlockMilestone,
  type SimState,
} from "../packages/sim/src/index";
import { SEED, groundAt } from "./road-fixtures";
import { frames, openCity } from "./helpers";

// Issue M5-06: the highway in the road tool. Before the Small city
// milestone the road type menu shows Highway greyed, with the population
// that opens it, and neither a click nor its key picks it. In a city past
// the Regional centre milestone it is picked and drawn: the readout's price
// is the construction less the freeway program's share, and the click is
// charged exactly that. A street drawn across it at grade is refused with
// the reason that says to raise or lower one of the two.
//
// The cities are built in Node with the sim and saved paused, and the page
// holds the worker's clock (`?heldclock`), so the sim steps only when the
// spec says and nothing moves between the readout and the charge.

type Vec3 = readonly [number, number, number];
declare const window: {
  cityCouncil: {
    advance(steps: number): Promise<number>;
    mirror: { state: { roads: { segType: ArrayLike<number>; segFlags: ArrayLike<number> } } | null };
    camera: Promise<{ rig: { setPose(position: Vec3, target: Vec3): void }; project(x: number, y: number, z: number): { x: number; y: number } }>;
  };
};

test.use({ viewport: { width: 1280, height: 800 } });
test.setTimeout(150_000);

const terrain = generateTerrain(SEED);
/** Screenshots also land here, for the pull request's evidence page. */
const EVIDENCE = process.env["HIGHWAYS_EVIDENCE_DIR"];
const HIGHWAY = roadTypeIndex("highway");
const OPENS_HIGHWAYS = MILESTONES[unlockMilestone("highways")];
// Seed 2026's ground near z 2800 is gentle enough for a highway's 6% grade.
const A: [number, number] = [4000, 2800];
const B: [number, number] = [4600, 2800];

/** A new city, funded, with its first `milestones` milestones credited. */
function city(milestones: number): SimState {
  const state = createState(SEED);
  creditMilestones(state, milestones);
  fundCity(state, 1_000_000_000);
  return state;
}

async function look(page: Page, x: number, z: number, height: number): Promise<void> {
  const g = groundAt(x, z);
  await page.evaluate(async ([p, t]) => (await window.cityCouncil.camera).rig.setPose(p, t), [[x, g + height, z + height * 0.75], [x, g, z]] as const);
  await frames(page, 4);
}

async function screenAt(page: Page, x: number, z: number): Promise<{ x: number; y: number }> {
  const h = Math.max(heightAt(terrain, x, z), terrain.waterLevel);
  return page.evaluate(async ([x, y, z]) => (await window.cityCouncil.camera).project(x, y, z), [x, h, z] as const);
}

let shotNo = 0;
/** A screenshot for the pull request: the page, or `what` with `around` CSS pixels of the page round it. */
async function attach(page: Page, testInfo: TestInfo, name: string, what?: Locator, around = 0): Promise<void> {
  const file = `${String(++shotNo).padStart(2, "0")}-${name.replace(/[^a-z0-9]+/gi, "-")}.png`;
  const path = testInfo.outputPath(file);
  const box = what ? await what.boundingBox() : null;
  const clip = box ? { x: Math.max(0, box.x - around), y: Math.max(0, box.y - around), width: box.width + 2 * around, height: box.height + 2 * around } : undefined;
  const png = await page.screenshot(clip ? { clip } : {});
  writeFileSync(path, png);
  if (EVIDENCE) {
    mkdirSync(EVIDENCE, { recursive: true });
    writeFileSync(`${EVIDENCE}/${file}`, png);
  }
  await testInfo.attach(name, { path, contentType: "image/png" });
}

const highways = (page: Page) =>
  page.evaluate((type) => {
    const r = window.cityCouncil.mirror.state?.roads;
    if (!r) return 0;
    let n = 0;
    for (let s = 0; s < r.segFlags.length; s++) if (((r.segFlags[s] ?? 0) & 1) !== 0 && r.segType[s] === type) n++;
    return n;
  }, HIGHWAY);

test("the highway is locked until its milestone, then drawn at the price less the freeway grant, and a street may not cross it at grade", async ({ page }, testInfo) => {
  if (!OPENS_HIGHWAYS) throw new Error("no milestone opens highways");
  const population = OPENS_HIGHWAYS.population.toLocaleString("en-US");

  await test.step("before its milestone the road tool shows Highway greyed, with the population that unlocks it, and neither a click nor J picks it", async () => {
    await openCity(page, serialize(city(unlockMilestone("highways"))), { query: "webgl&heldclock", name: "Before highways" });
    await look(page, 4300, 2800, 420);
    await page.keyboard.press("KeyR");
    await expect(page.locator("#road-tool")).toHaveAttribute("aria-pressed", "true");
    const highway = page.locator("#road-type-highway");
    await expect(highway).toHaveAttribute("data-locked", "true");
    await expect(highway).toHaveAttribute("aria-disabled", "true");
    await expect(highway.locator(".unlocks-at")).toHaveText(`Unlocks at ${population} residents`);
    await expect(highway).toHaveAttribute("title", `The highway is locked until the ${OPENS_HIGHWAYS.name} milestone, at ${population} residents`);
    // Forced: Playwright waits on `aria-disabled`, which the button keeps for its tooltip.
    await highway.click({ force: true });
    await page.keyboard.press("KeyJ");
    await expect(highway).toHaveAttribute("aria-pressed", "false");
    await expect(page.locator("#road-type-street")).toHaveAttribute("aria-pressed", "true");
    await attach(page, testInfo, "the road types with the highway locked", page.locator("#road-menu"), 20);
  });

  await test.step("once the freeway program opens the highway is picked and priced at its construction less the program's share, and the click is charged that", async () => {
    const opened = city(unlockMilestone("freewayProgram") + 1);
    await openCity(page, serialize(opened), { query: "webgl&heldclock", name: "Highways" });
    // Centred east of the middle, so the readout beside the pointer at the far end stays on screen.
    await look(page, 4400, 2800, 520);
    await page.keyboard.press("KeyR");
    await page.keyboard.press("KeyJ");
    await expect(page.locator("#road-type-highway")).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("#road-type-highway")).not.toHaveAttribute("data-locked", "true");
    const plan = planRoad(opened.roads, terrain, { from: { x: A[0], z: A[1] }, to: { x: B[0], z: B[1] }, type: "highway" });
    if (!plan.ok) throw new Error(plan.reason);
    const grant = grantFor(opened, HIGHWAY, plan.plan.cost);
    expect(grant).toBeGreaterThan(0);
    const a = await screenAt(page, ...A);
    const b = await screenAt(page, ...B);
    await page.mouse.click(a.x, a.y);
    await page.mouse.move(b.x, b.y, { steps: 8 });
    await frames(page, 3);
    const readout = page.locator("#road-readout");
    await expect(readout).toHaveAttribute("data-ok", "true");
    const cost = Number(await readout.getAttribute("data-cost"));
    const price = Number(await readout.getAttribute("data-price"));
    // The pointer lands on the grid near A and B, so the cost is read back rather than assumed.
    expect(price).toBe(cost - grantFor(opened, HIGHWAY, cost));
    expect(price).toBeLessThan(cost);
    await attach(page, testInfo, "a highway priced with the freeway grant off");
    await page.mouse.click(b.x, b.y);
    await frames(page, 2);
    await page.evaluate(() => window.cityCouncil.advance(1));
    await expect.poll(() => highways(page)).toBeGreaterThan(0);
    await page.keyboard.press("Escape");
    await page.mouse.move(10, 10);
    await frames(page, 4);
    await attach(page, testInfo, "the highway built");
  });

  await test.step("a street drawn across it at grade is refused, with the reason that says to raise or lower one of the two", async () => {
    await page.keyboard.press("KeyZ");
    await expect(page.locator("#road-type-street")).toHaveAttribute("aria-pressed", "true");
    const a = await screenAt(page, 4300, 2700);
    const b = await screenAt(page, 4300, 2880);
    await page.mouse.click(a.x, a.y);
    await page.mouse.move(b.x, b.y, { steps: 8 });
    await frames(page, 3);
    const readout = page.locator("#road-readout");
    await expect(readout).toHaveAttribute("data-ok", "false");
    await expect(page.locator("#road-reason")).toHaveText(HIGHWAY_SIDE);
    await attach(page, testInfo, "a street across the highway refused at grade", readout, 60);
    await page.keyboard.press("Escape");
  });
});
