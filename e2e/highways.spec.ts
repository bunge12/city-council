import { mkdirSync, writeFileSync } from "node:fs";
import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import {
  HIGHWAY_SIDE,
  MILESTONES,
  ROAD_TYPES,
  createState,
  creditMilestones,
  fundCity,
  generateTerrain,
  heightAt,
  roadTypeIndex,
  serialize,
  step,
  submit,
  unlockMilestone,
  type SimState,
} from "../packages/sim/src/index";
import { SEED, groundAt } from "./road-fixtures";
import { frames, openCity } from "./helpers";

// Issue M5-06: the highway in the road tool. Before the Small city
// milestone the road type menu shows Highway greyed, with the population
// that opens it, and neither a click nor its key picks it. In a city past
// that milestone it is picked and drawn, and the readout's price is its
// whole construction: the city pays all of a highway, as the milestone
// grants stand for the help of higher governments (#470). A street drawn
// across it at grade is refused with the reason that says to raise or
// lower one of the two.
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
const PER_METRE = ROAD_TYPES[HIGHWAY]?.buildCostPerMetre ?? NaN;
const OPENS_HIGHWAYS = MILESTONES[unlockMilestone("highways")];
// Seed 2026's ground near z 2800 is gentle enough for a highway's 13% grade.
const A: [number, number] = [4000, 2800];
const B: [number, number] = [4600, 2800];

/** A new city, funded, with its first `milestones` milestones credited. */
function city(milestones: number): SimState {
  const state = createState(SEED);
  creditMilestones(state, milestones);
  fundCity(state, 1_000_000_000);
  return state;
}

let seq = 0;
/** Builds `payload` in Node, stepping until it applies, and throws on a refusal. */
function build(state: SimState, payload: unknown): void {
  const result = submit(state, { seq: ++seq, playerId: "fixture", type: "BuildRoad", payload });
  if (!result.ok) throw new Error(`fixture road ${JSON.stringify(payload)} refused: ${result.reason}`);
  do step(state);
  while (state.pending.length > 0);
}

async function look(page: Page, x: number, z: number, height: number, back = 0.75): Promise<void> {
  const g = groundAt(x, z);
  await page.evaluate(async ([p, t]) => (await window.cityCouncil.camera).rig.setPose(p, t), [[x, g + height, z + height * back], [x, g, z]] as const);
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

test("the highway is locked until its milestone, then drawn at its whole construction price, and a street may not cross it at grade", async ({ page }, testInfo) => {
  if (!OPENS_HIGHWAYS) throw new Error("no milestone opens highways");
  const population = OPENS_HIGHWAYS.population.toLocaleString("en-US");

  await test.step("before its milestone the road tool shows Highway greyed, with the population that unlocks it, and neither a click nor J picks it", async () => {
    await openCity(page, serialize(city(unlockMilestone("highways"))), { query: "webgl&heldclock", name: "Before highways" });
    await look(page, 4300, 2800, 420);
    await page.keyboard.press("KeyR");
    await expect(page.locator("#road-tool")).toHaveAttribute("aria-pressed", "true");
    // The highway sits under the Large tab (#669).
    await page.locator("#road-size-large").click();
    const highway = page.locator("#road-type-highway");
    await expect(highway).toHaveAttribute("data-locked", "true");
    await expect(highway).toHaveAttribute("aria-disabled", "true");
    await expect(highway.locator(".unlocks-at")).toHaveText(`Unlocks at ${population} residents`);
    await expect(highway).toHaveAttribute("title", `The highway is locked until the ${OPENS_HIGHWAYS.name} milestone, at ${population} residents`);
    // Forced: Playwright waits on `aria-disabled`, which the button keeps for its tooltip.
    await highway.click({ force: true });
    await page.keyboard.press("KeyJ");
    await expect(highway).toHaveAttribute("aria-pressed", "false");
    await page.locator("#road-size-small").click();
    await expect(page.locator("#road-type-street")).toHaveAttribute("aria-pressed", "true");
    await attach(page, testInfo, "the road types with the highway locked", page.locator("#road-menu"), 20);
  });

  await test.step("once its milestone is reached the highway is picked, priced at its whole construction, and built", async () => {
    const opened = city(unlockMilestone("highways") + 1);
    await openCity(page, serialize(opened), { query: "webgl&heldclock", name: "Highways" });
    // Centred east of the middle, so the readout beside the pointer at the far end stays on screen.
    await look(page, 4400, 2800, 520);
    await page.keyboard.press("KeyR");
    await page.keyboard.press("KeyJ");
    await expect(page.locator("#road-type-highway")).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("#road-type-highway")).not.toHaveAttribute("data-locked", "true");
    const a = await screenAt(page, ...A);
    const b = await screenAt(page, ...B);
    await page.mouse.click(a.x, a.y);
    await page.mouse.move(b.x, b.y, { steps: 8 });
    await frames(page, 3);
    const readout = page.locator("#road-readout");
    await expect(readout).toHaveAttribute("data-ok", "true");
    const length = Number(await readout.getAttribute("data-length"));
    const cost = Number(await readout.getAttribute("data-cost"));
    const price = Number(await readout.getAttribute("data-price"));
    // The pointer lands on the grid near A and B, so the length is read back rather than assumed.
    expect(cost).toBe(Math.round(length * PER_METRE));
    expect(price).toBe(cost);
    await attach(page, testInfo, "a highway priced at its whole construction");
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

// A highway running on into an avenue in line (#1007): the median closes to a point and the lane lines carry on.
// At Low, which draws the same tapers and lines: at Balanced a slow CI runner took over the test's limit to draw five views in software.
test("a highway runs on into a large avenue, an avenue and a street with its median closed to a point and its lines carried on", async ({ page }, testInfo) => {
  const state = city(unlockMilestone("highways") + 1);
  const x = 4300;
  const joins = [["largeAvenue", 2800, 0], ["avenue", 2650, 0], ["street", 2500, 0], ["largeAvenue", 2350, 60]] as const;
  for (const [type, z, dz] of joins) {
    build(state, { from: { x: x - 200, z }, to: { x, z }, type: "highway" });
    build(state, { from: { x, z }, to: { x: x + 200, z: z + dz }, type });
  }
  await openCity(page, serialize(state), { query: "webgl&heldclock&preset=low", name: "Highways into avenues" });
  await expect.poll(() => highways(page)).toBeGreaterThanOrEqual(joins.length);
  for (const [type, z, dz] of joins) {
    await look(page, x - 10, z, 80, 0.15);
    await attach(page, testInfo, `a highway into ${type}${dz === 0 ? "" : " at a bend"}`);
  }
  await look(page, x - 15, 2800, 30, 1.6);
  await attach(page, testInfo, "a highway into largeAvenue from low down");
});
